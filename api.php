<?php

declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function answer(int $code, array $result): never {
    http_response_code($code);
    echo json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}
function bad(string $message, int $status = 400): never { answer($status, ['error' => $message]); }
function statement(PDO $db, string $sql, array $values = []): PDOStatement {
    $st = $db->prepare($sql);
    $st->execute($values);
    return $st;
}
function timestamp(): int { return (int) round(microtime(true) * 1000); }
function postBody(): array {
    $body = file_get_contents('php://input', false, null, 0, 16385);
    if ($body === false || strlen($body) > 16384) bad('El formulario es demasiado grande.');
    $data = json_decode($body, true);
    if (!is_array($data) || array_is_list($data)) bad('El formulario no tiene un formato válido.');
    return $data;
}
function sameOrigin(): bool {
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin === '') return true;
    $originHost = parse_url($origin, PHP_URL_HOST);
    $originPort = parse_url($origin, PHP_URL_PORT);
    $host = $_SERVER['HTTP_HOST'] ?? '';
    $target = $originHost . ($originPort ? ':' . $originPort : '');
    return is_string($originHost) && $host !== '' && strcasecmp($target, $host) === 0;
}
function sessionCookie(string $token, bool $delete = false): void {
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ||
        strtolower($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
    setcookie('vitacare_session', $token, [
        'expires' => $delete ? time() - 3600 : time() + 7 * 86400,
        'path' => '/', 'secure' => $https, 'httponly' => true, 'samesite' => 'Lax'
    ]);
}
function currentUser(PDO $db): ?array {
    $token = $_COOKIE['vitacare_session'] ?? '';
    if (!is_string($token) || !preg_match('/^[0-9a-f]{64}$/D', $token)) return null;
    $row = statement($db, 'SELECT u.id,u.account,u.name,u.email FROM sessions s
        INNER JOIN users u ON s.user_id = u.id
        WHERE s.token_hash = ? AND s.expires_at > ?', [hash('sha256',$token), timestamp()])->fetch();
    return $row ?: null;
}
function publicUser(?array $u): ?array {
    return $u ? ['account'=>$u['account'], 'name'=>$u['name'], 'gmail'=>$u['email']] : null;
}
function adult(string $value): bool {
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/D', $value)) return false;
    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value, new DateTimeZone('UTC'));
    if (!$date || $date->format('Y-m-d') !== $value) return false;
    $today = new DateTimeImmutable('today', new DateTimeZone('UTC'));
    $age = $date->diff($today)->y;
    return $date <= $today && $age >= 18 && $age < 120;
}
function normalizeCart(mixed $raw): array {
    if (!is_array($raw) || count($raw) > 80) bad('Carrito inválido.');
    $categories = ['Pastilleros','Medicamentos','Objetos de curación','Dispositivos de apoyo','Salud sexual'];
    $byKey = [];
    foreach ($raw as $item) {
        if (!is_array($item)) bad('Revisa los productos del carrito.');
        $name = is_string($item['name'] ?? null) ? trim($item['name']) : '';
        $category = is_string($item['category'] ?? null) ? trim($item['category']) : '';
        $rawPrice = $item['price'] ?? null;
        $rawQty = $item['quantity'] ?? null;
        $icon = is_string($item['icon'] ?? null) ? trim($item['icon']) : '';
        $price = is_numeric($rawPrice) ? (float)$rawPrice : -1;
        $quantity = is_numeric($rawQty) ? (float)$rawQty : 0;
        if ($name === '' || mbLen($name) > 120 || !in_array($category,$categories,true) ||
            !is_finite($price) || $price < 0 || $price > 100000 ||
            !is_finite($quantity) || $quantity < 1 || $quantity > 50 || floor($quantity) != $quantity ||
            strlen($icon) > 180) bad('Revisa el nombre, categoría, precio y cantidad del producto.');
        if (!preg_match('~^img/productos/[\w/.-]+\.(?:jpg|jpeg|png|webp)$~iD', $icon)) $icon = '';
        $key = $category . '|' . $name;
        if (isset($byKey[$key])) $byKey[$key]['quantity'] = min(50, $byKey[$key]['quantity'] + (int)$quantity);
        else $byKey[$key] = compact('name','category','price') + ['quantity'=>(int)$quantity, 'icon'=>$icon];
    }
    return array_values($byKey);
}
function mbLen(string $text): int { return function_exists('mb_strlen') ? mb_strlen($text, 'UTF-8') : strlen($text); }
function validDate(string $date): bool {
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/D', $date)) return false;
    $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date, new DateTimeZone('UTC'));
    return $parsed !== false && $parsed->format('Y-m-d') === $date;
}
function validMedicine(array $body): array {
    $name = trim(preg_replace('/\s+/u', ' ', (string)($body['name'] ?? '')) ?? '');
    $time = (string)($body['time'] ?? '');
    $interval = $body['interval'] ?? null;
    $days = $body['days'] ?? null;
    $doseQuantity = $body['doseQuantity'] ?? 1;
    $stock = $body['stock'] ?? 0;
    $minStock = $body['minStock'] ?? 3;
    $startDate = (string)($body['startDate'] ?? gmdate('Y-m-d'));
    $durationDays = $body['durationDays'] ?? 30;
    $compartment = (string)($body['compartment'] ?? 'Semanal');
    $weekdays = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
    if ($name === '' || mbLen($name) > 100 ||
        !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/D', $time) ||
        !in_array($interval,[4,6,8,12,24],true) ||
        !is_array($days) || !array_is_list($days) || count($days) < 1 || count($days) > 7 ||
        count(array_unique($days)) !== count($days)) bad('Revisa el nombre, la hora, la frecuencia y los días.');
    foreach ($days as $day) if (!is_string($day) || !in_array($day,$weekdays,true)) bad('Revisa los días.');
    foreach ([[$doseQuantity,1,50],[$stock,0,100000],[$minStock,0,100000],[$durationDays,1,3650]] as [$number,$min,$max]) {
        if (!is_int($number) && !(is_string($number) && ctype_digit($number))) bad('Las cantidades deben ser números enteros.');
        if ((int)$number < $min || (int)$number > $max) bad('Revisa las cantidades del tratamiento.');
    }
    if (!validDate($startDate) || !in_array($compartment,['Semanal','EXTRA'],true)) bad('Revisa la fecha o el compartimento.');
    return ['name'=>$name,'time'=>$time,'interval'=>(int)$interval,'days'=>$days,
        'doseQuantity'=>(int)$doseQuantity,'stock'=>(int)$stock,'minStock'=>(int)$minStock,
        'startDate'=>$startDate,'durationDays'=>(int)$durationDays,'compartment'=>$compartment];
}
function medPublic(array $row): array {
    return ['id'=>$row['id'], 'name'=>$row['name'],'time'=>$row['first_time'],
        'interval'=>(int)$row['every_hours'],'days'=>json_decode($row['weekdays_json'], true),
        'doseQuantity'=>(int)$row['dose_quantity'],'stock'=>(int)$row['stock'],
        'minStock'=>(int)$row['min_stock'],'startDate'=>$row['start_date'],
        'durationDays'=>(int)$row['duration_days'],'compartment'=>$row['compartment']];
}
function scheduledDose(array $med, string $date, string $time): bool {
    if (!validDate($date) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/D', $time)) return false;
    $ref = DateTimeImmutable::createFromFormat('!Y-m-d', $date, new DateTimeZone('UTC'));
    $start = DateTimeImmutable::createFromFormat('!Y-m-d', $med['start_date'], new DateTimeZone('UTC'));
    if (!$ref || !$start) return false;
    $weekdays = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
    $days = json_decode($med['weekdays_json'],true);
    $startMinutes = (int)substr($med['first_time'],0,2)*60+(int)substr($med['first_time'],3,2);
    $targetMinutes = (int)substr($time,0,2)*60+(int)substr($time,3,2);
    for ($offset = 0; $offset <= 1; $offset++) {
        $source = $ref->modify('-'.$offset.' days');
        $elapsed = (int)$start->diff($source)->format('%r%a');
        if ($elapsed < 0 || $elapsed >= (int)$med['duration_days']) continue;
        if (!in_array($weekdays[(int)$source->format('w')],$days,true)) continue;
        for ($count=0; $count < 24/(int)$med['every_hours']; $count++) {
            $absolute = $startMinutes + $count * (int)$med['every_hours'] * 60;
            if (intdiv($absolute,1440) === $offset && $absolute % 1440 === $targetMinutes) return true;
        }
    }
    return false;
}
function uuid(): string {
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    $hex = bin2hex($bytes);
    return substr($hex,0,8).'-'.substr($hex,8,4).'-'.substr($hex,12,4).'-'.substr($hex,16,4).'-'.substr($hex,20);
}
function rateLimited(PDO $db): bool {
    $ip = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $now = timestamp();
    $row = statement($db, 'SELECT window_start, attempts FROM login_attempts WHERE ip_hash=?', [$ip])->fetch();
    if (!$row || $now - (int)$row['window_start'] > 900000) {
        statement($db, 'INSERT INTO login_attempts(ip_hash,window_start,attempts) VALUES (?,?,1)
            ON CONFLICT(ip_hash) DO UPDATE SET window_start=excluded.window_start,attempts=1', [$ip, $now]);
        return false;
    }
    $count = (int)$row['attempts']+1;
    statement($db, 'UPDATE login_attempts SET attempts=? WHERE ip_hash=?',[$count,$ip]);
    return $count > 30;
}

try {
    if (!extension_loaded('pdo_sqlite')) bad('Este alojamiento necesita PHP con PDO_SQLITE habilitado.', 503);
    $dataDir = (string)(getenv('DATOS_DIR') ?: __DIR__ . '/datos');
    if (!is_dir($dataDir) && !mkdir($dataDir,0700,true) && !is_dir($dataDir)) bad('No se pudo crear la carpeta de datos.',503);
    $db = new PDO('sqlite:'.$dataDir.'/vitacare.sqlite',null,null,[
        PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC
    ]);
    $db->exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    $db->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account TEXT NOT NULL COLLATE NOCASE UNIQUE,
          name TEXT NOT NULL,
          birth_date TEXT NOT NULL,
          email TEXT NOT NULL COLLATE NOCASE UNIQUE,
          password_salt TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE TABLE IF NOT EXISTS shopping_carts (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          items_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS medications (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          first_time TEXT NOT NULL,
          every_hours INTEGER NOT NULL,
          weekdays_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_med_user ON medications(user_id);
        CREATE TABLE IF NOT EXISTS medication_doses (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          med_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
          dose_date TEXT NOT NULL,
          dose_time TEXT NOT NULL,
          taken_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, med_id, dose_date, dose_time)
        );
        CREATE TABLE IF NOT EXISTS login_attempts (
          ip_hash TEXT PRIMARY KEY,
          window_start INTEGER NOT NULL,
          attempts INTEGER NOT NULL
        );
        SQL);
    $columns = [
        'stock' => 'INTEGER NOT NULL DEFAULT 0',
        'dose_quantity' => 'INTEGER NOT NULL DEFAULT 1',
        'min_stock' => 'INTEGER NOT NULL DEFAULT 3',
        'start_date' => "TEXT NOT NULL DEFAULT '2020-01-01'",
        'duration_days' => 'INTEGER NOT NULL DEFAULT 36500',
        'compartment' => "TEXT NOT NULL DEFAULT 'Semanal'"
    ];
    $existing = array_column($db->query('PRAGMA table_info(medications)')->fetchAll(), 'name');
    foreach ($columns as $name => $definition) {
        if (!in_array($name, $existing, true)) $db->exec("ALTER TABLE medications ADD COLUMN $name $definition");
    }

    $route = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH) ?: '';
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($method === 'GET' && $route === '/api/session') answer(200,['user'=>publicUser(currentUser($db))]);

    if (in_array($route,['/api/cart','/api/meds','/api/doses'],true) || str_starts_with($route,'/api/meds/')) {
        $user = currentUser($db);
        if (!$user) bad('Inicia sesión para sincronizar tus datos.',401);
        if ($method !== 'GET' && !sameOrigin()) bad('Solicitud no permitida.',403);
        $userId = (int)$user['id'];

        if ($route === '/api/cart') {
            if ($method === 'GET') {
                $record = statement($db,'SELECT items_json FROM shopping_carts WHERE user_id=?',[$userId])->fetch();
                answer(200,['items'=>$record ? json_decode($record['items_json'],true) : []]);
            }
            if ($method === 'PUT') {
                $items = normalizeCart(postBody()['items'] ?? null);
                statement($db, 'INSERT INTO shopping_carts(user_id,items_json,updated_at) VALUES (?,?,?)
                    ON CONFLICT(user_id) DO UPDATE SET items_json=excluded.items_json,updated_at=excluded.updated_at',
                    [$userId,json_encode($items,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES),timestamp()]);
                answer(200,['items'=>$items]);
            }
        }
        if ($route === '/api/meds') {
            if ($method === 'GET') {
                $records = statement($db,'SELECT * FROM medications WHERE user_id=? ORDER BY created_at,id',[$userId])->fetchAll();
                $recent = statement($db,'SELECT med_id,dose_date,dose_time,taken_at FROM medication_doses
                    WHERE user_id=? AND dose_date>=?',[$userId,gmdate('Y-m-d',time()-9*86400)])->fetchAll();
                answer(200,['meds'=>array_map('medPublic',$records),'doses'=>$recent]);
            }
            if ($method === 'POST') {
                $med = validMedicine(postBody());
                $id = uuid();
                statement($db,'INSERT INTO medications(id,user_id,name,first_time,every_hours,weekdays_json,created_at,
                    stock,dose_quantity,min_stock,start_date,duration_days,compartment) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    [$id,$userId,$med['name'],$med['time'],$med['interval'],json_encode($med['days'],JSON_UNESCAPED_UNICODE),timestamp(),
                    $med['stock'],$med['doseQuantity'],$med['minStock'],$med['startDate'],$med['durationDays'],$med['compartment']]);
                answer(201,['med'=>['id'=>$id]+$med]);
            }
        }
        if (str_starts_with($route,'/api/meds/') && str_ends_with($route,'/stock')) {
            $id = rawurldecode(substr($route,strlen('/api/meds/'),-strlen('/stock')));
            if (!preg_match('/^[a-f0-9-]{36}$/iD',$id)) bad('Identificador inválido.');
            if ($method !== 'PATCH') bad('Método no permitido.',405);
            $stock = postBody()['stock'] ?? null;
            if ((!is_int($stock) && !(is_string($stock) && ctype_digit($stock))) ||
                (int)$stock < 0 || (int)$stock > 100000) bad('La cantidad debe ser un entero entre 0 y 100000.');
            $result = statement($db,'UPDATE medications SET stock=? WHERE id=? AND user_id=?',[(int)$stock,$id,$userId]);
            if ($result->rowCount() === 0) {
                $exists = statement($db,'SELECT id FROM medications WHERE id=? AND user_id=?',[$id,$userId])->fetch();
                if (!$exists) bad('Medicamento no encontrado.',404);
            }
            answer(200,['ok'=>true,'stock'=>(int)$stock]);
        }
        if (str_starts_with($route,'/api/meds/')) {
            $id = rawurldecode(substr($route,strlen('/api/meds/')));
            if (!preg_match('/^[a-f0-9-]{36}$/iD',$id)) bad('Identificador inválido.');
            if ($method === 'DELETE') {
                $st = statement($db,'DELETE FROM medications WHERE id=? AND user_id=?',[$id,$userId]);
                if (!$st->rowCount()) bad('No se encontró el medicamento.',404);
                answer(200,['ok'=>true]);
            }
            if ($method === 'PUT') {
                $med = validMedicine(postBody());
                $st = statement($db,'UPDATE medications SET name=?,first_time=?,every_hours=?,weekdays_json=?,
                    stock=?,dose_quantity=?,min_stock=?,start_date=?,duration_days=?,compartment=? WHERE id=? AND user_id=?',
                    [$med['name'],$med['time'],$med['interval'],json_encode($med['days'],JSON_UNESCAPED_UNICODE),
                    $med['stock'],$med['doseQuantity'],$med['minStock'],$med['startDate'],$med['durationDays'],$med['compartment'],$id,$userId]);
                if (!$st->rowCount()) {
                    $present = statement($db,'SELECT id FROM medications WHERE id=? AND user_id=?',[$id,$userId])->fetch();
                    if (!$present) bad('No se encontró el medicamento.',404);
                }
                answer(200,['med'=>['id'=>$id]+$med]);
            }
        }
        if ($route === '/api/doses' && $method === 'POST') {
            $body = postBody();
            $id = (string)($body['medId'] ?? '');
            $date = (string)($body['date'] ?? '');
            $time = (string)($body['time'] ?? '');
            if (!preg_match('/^[a-f0-9-]{36}$/iD',$id) || !validDate($date) ||
                !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/D',$time)) bad('La toma indicada no es válida.');
            $db->exec('BEGIN IMMEDIATE');
            try {
                $med = statement($db,'SELECT * FROM medications WHERE id=? AND user_id=?',[$id,$userId])->fetch();
                if (!$med || !scheduledDose($med,$date,$time)) {
                    $db->rollBack();
                    bad('La toma no corresponde al tratamiento programado.');
                }
                $previous = statement($db,'SELECT 1 FROM medication_doses WHERE user_id=? AND med_id=? AND dose_date=? AND dose_time=?',[$userId,$id,$date,$time])->fetch();
                $taken = ($body['taken'] ?? null) !== false;
                if (!$taken && $previous) {
                    statement($db,'DELETE FROM medication_doses WHERE user_id=? AND med_id=? AND dose_date=? AND dose_time=?',[$userId,$id,$date,$time]);
                    statement($db,'UPDATE medications SET stock=stock+? WHERE id=? AND user_id=?',[(int)$med['dose_quantity'],$id,$userId]);
                } elseif ($taken && !$previous) {
                    if ((int)$med['stock'] < (int)$med['dose_quantity']) {
                        $db->rollBack();
                        bad('No hay existencias suficientes registradas. Revisa o repón el inventario antes de confirmar.',409);
                    }
                    statement($db,'UPDATE medications SET stock=stock-? WHERE id=? AND user_id=?',[(int)$med['dose_quantity'],$id,$userId]);
                    statement($db,'INSERT INTO medication_doses(user_id,med_id,dose_date,dose_time,taken_at) VALUES(?,?,?,?,?)',[$userId,$id,$date,$time,timestamp()]);
                }
                $remaining = statement($db,'SELECT stock,min_stock FROM medications WHERE id=? AND user_id=?',[$id,$userId])->fetch();
                $db->commit();
                answer(200,['ok'=>true,'taken'=>$taken,'stock'=>(int)$remaining['stock'],
                    'lowStock'=>(int)$remaining['stock'] <= (int)$remaining['min_stock']]);
            } catch (Throwable $e) {
                if ($db->inTransaction()) $db->rollBack();
                throw $e;
            }
        }
        bad('Método no permitido.',405);
    }

    if ($method !== 'POST' || !in_array($route,['/api/register','/api/login','/api/logout'],true)) bad('Ruta no encontrada.',404);
    if (!sameOrigin()) bad('Solicitud no permitida.',403);
    if ($route === '/api/logout') {
        $token = $_COOKIE['vitacare_session'] ?? '';
        if (is_string($token) && preg_match('/^[a-f0-9]{64}$/D',$token))
            statement($db,'DELETE FROM sessions WHERE token_hash=?',[hash('sha256',$token)]);
        sessionCookie('',true);
        answer(200,['ok'=>true]);
    }
    if (rateLimited($db)) bad('Demasiados intentos. Inténtalo de nuevo más tarde.',429);
    $body = postBody();
    if ($route === '/api/register') {
        $account = trim((string)($body['account'] ?? ''));
        $name = trim(preg_replace('/\s+/u',' ',(string)($body['name'] ?? '')) ?? '');
        $birthDate = trim((string)($body['birthDate'] ?? ''));
        $email = strtolower(trim((string)($body['gmail'] ?? '')));
        $password = (string)($body['password'] ?? '');
        if ($account === '' || mbLen($account)>60 || $name === '' || mbLen($name)>120 || !adult($birthDate))
            bad('Revisa el ID, el nombre y la fecha de nacimiento (18 años o más).');
        if (!preg_match('/^[^\s@]+@gmail\.com$/D',$email) || strlen($email)>254)
            bad('Ingresa una dirección válida de Gmail.');
        if (strlen($password)<8 || strlen($password)>1024)
            bad('Utiliza una contraseña de al menos 8 caracteres.');
        try {
            statement($db,'INSERT INTO users(account,name,birth_date,email,password_salt,password_hash,created_at)
                VALUES (?,?,?,?,?,?,?)',[$account,$name,$birthDate,$email,'',password_hash($password,PASSWORD_DEFAULT),timestamp()]);
        } catch (PDOException $e) {
            if (str_contains($e->getMessage(),'UNIQUE constraint failed')) bad('Ese correo o número de cuenta ya está registrado.',409);
            throw $e;
        }
        answer(201,['ok'=>true,'message'=>'Cuenta creada. Ya puedes iniciar sesión.']);
    }
    $name = strtolower(trim(preg_replace('/\s+/u',' ',(string)($body['name'] ?? '')) ?? ''));
    $email = strtolower(trim((string)($body['gmail'] ?? '')));
    $password = (string)($body['password'] ?? '');
    if ($email === '' || $password === '') bad('Ingresa tu correo y contraseña.');
    $found = statement($db,'SELECT * FROM users WHERE email=?',[$email])->fetch();
    if (!$found || !password_verify($password,(string)$found['password_hash']) ||
        ($name !== '' && $name !== strtolower((string)$found['name'])))
        bad('Nombre, correo o contraseña incorrectos.',401);
    $token = bin2hex(random_bytes(32));
    statement($db,'DELETE FROM sessions WHERE expires_at < ?',[timestamp()]);
    statement($db,'INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',
        [hash('sha256',$token),$found['id'],timestamp()+7*86400000]);
    sessionCookie($token);
    answer(200,['ok'=>true,'user'=>publicUser($found)]);
} catch (Throwable $e) {
    error_log('[VitaCare PHP] '.$e->getMessage());
    bad('No se pudo completar la solicitud. Revisa la configuración de PHP y SQLite.',500);
}
