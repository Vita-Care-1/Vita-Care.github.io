
(function () {
  'use strict';
  const CLAVE_LOCAL = 'vitacare_cart';
  const categorias = ['Pastilleros', 'Medicamentos', 'Objetos de curación', 'Dispositivos de apoyo', 'Salud sexual'];
  const cleanText = (valor, max) => String(valor || '').trim().slice(0, max);
  const precioValido = numero => Number.isFinite(numero) && numero >= 0 && numero <= 100000;
  let productos = [];
  let cuenta = null;
  let version = 0;
  let cola = Promise.resolve();
  let cargando = Promise.resolve();

  function limpiar(lista) {
    if (!Array.isArray(lista)) return [];
    const mapa = new Map();
    for (const item of lista.slice(0, 80)) {
      const name = cleanText(item?.name, 120);
      const category = cleanText(item?.category, 60);
      const price = Number(item?.price);
      const quantity = Math.min(50, Math.max(1, Math.trunc(Number(item?.quantity) || 1)));
      const icon = cleanText(item?.icon, 180);
      if (!name || !categorias.includes(category) || !precioValido(price)) continue;
      const clave = category + '|' + name;
      if (mapa.has(clave)) mapa.get(clave).quantity = Math.min(50, mapa.get(clave).quantity + quantity);
      else mapa.set(clave, { name, category, price, quantity, icon: /^img\/productos\/[\w/.-]+\.(?:jpg|jpeg|png|webp)$/i.test(icon) ? icon : '' });
    }
    return Array.from(mapa.values());
  }
  function locales() {
    try { return limpiar(JSON.parse(localStorage.getItem(CLAVE_LOCAL) || '[]')); }
    catch { return []; }
  }
  productos = locales();
  function mostrarCantidad() {
    const total = productos.reduce((s, p) => s + p.quantity, 0);
    document.querySelectorAll('#cart-count').forEach(n => { n.textContent = total; });
  }
  function notificar() {
    mostrarCantidad();
    document.dispatchEvent(new Event('vitacare:cart-changed'));
  }
  function leer() { return productos.map(p => ({ ...p })); }
  async function pedir(url, method, payload) {
    const res = await fetch(url, {method, credentials:'same-origin',
      headers: payload === undefined ? {} : {'Content-Type':'application/json'},
      body: payload === undefined ? undefined : JSON.stringify(payload)});
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(json.error || 'No se pudo guardar el carrito.');
    return json;
  }
  function errorGuardado(error) {
    console.warn('VitaCare, carrito:', error);
    const aviso = document.getElementById('cartSyncStatus');
    if (aviso) { aviso.textContent = 'No se pudieron sincronizar los cambios. Verifica tu conexión.'; aviso.hidden = false; }
  }
  function guardarRemoto() {
    const momento = ++version;
    const correo = cuenta;
    const items = leer();
    cola = cola.catch(() => {}).then(async () => {
      if (momento !== version || correo !== cuenta) return;
      await pedir('/api/cart','PUT',{items});
      const aviso = document.getElementById('cartSyncStatus');
      if (aviso) aviso.hidden = true;
    }).catch(errorGuardado);
  }
  function guardar(lista) {
    productos = limpiar(lista);
    notificar();
    if (cuenta) guardarRemoto();
    else localStorage.setItem(CLAVE_LOCAL, JSON.stringify(productos));
  }
  async function cambiarCuenta(usuario) {
    const nueva = usuario?.gmail || null;
    if (cuenta === nueva) return cargando;
    cuenta = nueva;
    ++version;
    if (!cuenta) { productos = locales(); notificar(); return; }
    const correo = cuenta;
    const invitados = locales();
    cargando = (async () => {
      try {
        const res = await pedir('/api/cart','GET');
        if (correo !== cuenta) return;
        productos = limpiar(res.items);
        if (invitados.length) {
          productos = limpiar([...productos, ...invitados]);
          await pedir('/api/cart','PUT',{items:leer()});
          localStorage.removeItem(CLAVE_LOCAL);
        }
        notificar();
      } catch (err) { errorGuardado(err); productos=[]; notificar(); }
    })();
    return cargando;
  }
  let toastTimer;
  function avisoAgregado(nombre) {
    let n = document.getElementById('toastNotification');
    if (!n) {
      n = document.createElement('div');
      n.className='toast-notification'; n.id='toastNotification'; n.setAttribute('role','status');
      n.innerHTML='<span class="toast-icon">✓</span><div class="toast-text"><strong>Producto agregado</strong><p id="toastProductName"></p></div><a href="carrito.html" class="toast-go">Ver carrito</a>';
      document.body.append(n);
    }
    n.querySelector('#toastProductName').textContent = nombre;
    n.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => n.classList.remove('show'), 3500);
  }
  async function agregar(name, category, price, icon, qty=1) {
    await listo;
    const n = cleanText(name,120), c = cleanText(category,60);
    const p = Number(price), cantidad = Math.min(50,Math.max(1,Math.trunc(Number(qty)||1)));
    if (!n || !categorias.includes(c) || !precioValido(p)) return false;
    const lista = leer();
    const actual = lista.find(x => x.name === n && x.category === c);
    if (actual) actual.quantity = Math.min(50,actual.quantity+cantidad);
    else lista.push({name:n,category:c,price:p,icon:cleanText(icon,180),quantity:cantidad});
    guardar(lista);
    avisoAgregado(n);
    return true;
  }
  document.addEventListener('click', function (event) {
    const boton = event.target.closest('[data-add-product]');
    if (!boton || boton.disabled) return;
    const tarjeta = boton.closest('.product-card');
    if (!tarjeta) return;
    const nombre = tarjeta.querySelector('.product-title')?.textContent.trim();
    const categoria = tarjeta.querySelector('.category-label')?.textContent.trim();
    const textoPrecio = tarjeta.querySelector('.product-price')?.textContent.trim() || '';
    const precio = Number(textoPrecio.replace(/[^0-9.,]/g,'').replace(/,/g,''));
    const foto = tarjeta.querySelector('.product-photo')?.dataset.src || '';
    if (!nombre || !categorias.includes(categoria) || !textoPrecio.includes('$') || !precioValido(precio)) return;
    agregar(nombre,categoria,precio,foto);
  });
  const listo = (window.VitaCareAuth?.ready || Promise.resolve(null)).then(cambiarCuenta);
  document.addEventListener('vitacare:session',e => cambiarCuenta(e.detail));
  window.addEventListener('storage',e => {if(e.key===CLAVE_LOCAL && !cuenta){productos=locales();notificar();}});
  window.VitaCareCart={ready:listo,readCart:leer,writeCart:guardar,addToCart:agregar,updateCartBadge:mostrarCantidad};
  window.addToCart=agregar;
  mostrarCantidad();
})();
