
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('medForm');
  if (!form || !$('weeklySchedule')) return;
  const days = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
  const weekDays = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
  const ONE_DAY = 86400000;
  let meds = [], doses = [], editing = null, loading = false;
  let active = null, alarmQueue = [], audio = null, soundTimer = null;
  const user = () => window.VitaCareAuth?.user;
  const make = (tag, cls, txt) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (txt !== undefined) element.textContent = txt;
    return element;
  };
  const iso = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const dateFrom = date => { const [y,m,d]=date.split('-').map(Number); return new Date(y,m-1,d,12); };
  const addDays = (date, count) => { const result = new Date(date); result.setDate(result.getDate()+count); return result; };
  const endDate = med => iso(addDays(dateFrom(med.startDate), med.durationDays-1));
  const weekday = date => weekDays[date.getDay()];
  const hasTaken = dose => doses.some(d => d.med_id === dose.medId && d.dose_date === dose.date && d.dose_time === dose.time);
  const doseKey = dose => `${dose.medId}|${dose.date}|${dose.time}`;
  const intervalText = interval => interval === 24 ? 'Una vez al día' : `Cada ${interval} horas`;

  function slots(med) {
    const [h,m] = med.time.split(':').map(Number);
    const initial = h * 60 + m;
    const all = [];
    for (let i=0; i<24/med.interval; i++) {
      const total = initial + i * med.interval * 60;
      const minutes = total%1440;
      all.push({ time:`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`,
        offset: Math.floor(total/1440) });
    }
    return all;
  }
  function scheduled(date) {
    const result = [];
    for (const med of meds) {
      for (const slot of slots(med)) {
        const sourceDate = addDays(date, -slot.offset);
        const sourceIso = iso(sourceDate);
        if (sourceIso < med.startDate || sourceIso > endDate(med) || !med.days.includes(weekday(sourceDate))) continue;
        result.push({medId:med.id,name:med.name,time:slot.time,date:iso(date),
          doseQuantity:med.doseQuantity,compartment:med.compartment,stock:med.stock});
      }
    }
    return result.sort((a,b)=>a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
  }
  function nextDose() {
    const now = new Date();
    const minute = now.getHours()*60 + now.getMinutes();
    for (let offset=0; offset<=35; offset++) {
      const date = addDays(now,offset);
      const next = scheduled(date).find(d => !hasTaken(d) && (offset > 0 || Number(d.time.slice(0,2))*60+Number(d.time.slice(3)) >= minute));
      if (next) return next;
    }
    return null;
  }
  function notice(message, error=false) {
    const status = $('pastilleroStatus');
    if (!status) return;
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('is-error',error);
  }
  async function api(path, method='GET', data) {
    const response = await fetch(path,{method,credentials:'same-origin',
      headers: data===undefined ? {} : {'Content-Type':'application/json'},
      body: data===undefined ? undefined : JSON.stringify(data)});
    const result = await response.json().catch(()=>({}));
    if (!response.ok) throw new Error(result.error || 'No se pudieron guardar los cambios.');
    return result;
  }
  function clock() {
    const now = new Date();
    if ($('digitalClock')) $('digitalClock').textContent = now.toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'});
    if ($('digitalDate')) $('digitalDate').textContent = now.toLocaleDateString('es-MX',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
    const next = nextDose();
    const text = !user() ? 'Inicia sesión para consultar tus dosis.' : next ? `${next.date} · ${next.time} · ${next.name}` : 'No hay próximas tomas programadas.';
    if ($('digitalNext')) $('digitalNext').textContent = text;
    if ($('nextDoseText')) $('nextDoseText').textContent = next ? `${next.time} · ${next.name} (${next.date})` : 'Sin próximas tomas.';
  }
  async function load() {
    if (!user()) {
      meds=[];doses=[];loading=false;alarmQueue=[];active=null;
      stopSound();$('alarmOverlay')?.classList.remove('active');render();return;
    }
    loading=true;render();
    try {
      const data = await api('/api/meds');
      meds=data.meds; doses=data.doses;
      notice('');
      showMigration();
    } catch(err) { notice('No fue posible cargar tus tratamientos: '+err.message,true); }
    finally {loading=false;render();checkAlarms();}
  }
  function renderToday() {
    const list = $('todayDoseList');
    list.replaceChildren();
    const today=scheduled(new Date());
    $('todayDate').textContent=new Date().toLocaleDateString('es-MX',{weekday:'long',day:'numeric',month:'long'});
    $('doseProgress').textContent=`${today.filter(hasTaken).length} / ${today.length} tomas confirmadas`;
    if (!user()) {list.append(make('p','schedule-message','Inicia sesión para registrar tus tomas.'));return;}
    if (!today.length) {list.append(make('p','schedule-message','No hay tomas programadas para hoy.'));return;}
    for (const dose of today) {
      const taken=hasTaken(dose),med=meds.find(x=>x.id===dose.medId);
      const row=make('div','dose-row'+(taken?' is-taken':''));
      row.append(make('span','dose-hour',dose.time));
      const detail=make('div','dose-details');
      detail.append(make('strong','',dose.name));
      detail.append(make('small','',taken?'Toma confirmada':`${dose.doseQuantity} pastilla(s) · Disponibles: ${med?.stock??0}`));
      const button=make('button',taken?'dose-undo':'dose-mark',taken?'Deshacer':'Confirmar toma');
      button.type='button';button.disabled=loading;
      button.addEventListener('click',()=>markTaken(dose,!taken));
      row.append(detail,button);list.append(row);
    }
  }
  function renderWeek() {
    const grid=$('weeklySchedule');grid.replaceChildren();
    if (!user()) {grid.append(make('p','schedule-message','Inicia sesión para consultar los compartimentos.'));return;}
    const today=new Date();
    const start=addDays(today,-((today.getDay()+6)%7));
    days.forEach((day,index)=>{
      const date=addDays(start,index),dosesForDay=scheduled(date);
      const card=make('article','day-card'+(iso(date)===iso(today)?' today-card':''));
      const head=make('div','day-header');
      head.append(make('strong','',day));head.append(make('small','',`${date.getDate()}/${date.getMonth()+1} · ${dosesForDay.length} toma(s)`));
      card.append(head);
      if(!dosesForDay.length)card.append(make('p','no-medications','Sin dosis asignadas.'));
      dosesForDay.forEach(dose=>{
        const entry=make('div','med-item');
        entry.append(make('strong','',dose.name));
        entry.append(make('span','med-times',`${dose.time} · ${dose.doseQuantity} pastilla(s)`));
        if(dose.compartment==='EXTRA')entry.append(make('small','med-meta','Ubicación EXTRA'));
        card.append(entry);
      });
      grid.append(card);
    });
    const extra=$('extraCompartment');
    if(extra){
      extra.replaceChildren();extra.append(make('strong','', 'Compartimento EXTRA'));
      const extraMeds=meds.filter(m=>m.compartment==='EXTRA' && iso(new Date())<=endDate(m));
      if(!extraMeds.length)extra.append(make('p','no-medications','Sin medicamentos adicionales registrados.'));
      extraMeds.forEach(m=>{
        const entry=make('div','med-item');
        entry.append(make('strong','',m.name));
        entry.append(make('span','med-times',`${m.stock} pastilla(s) registradas`));
        extra.append(entry);
      });
    }
  }
  function renderStock(){
    const list=$('stockList');if(!list)return;
    list.replaceChildren();
    if(!user()){list.append(make('p','schedule-message','Inicia sesión para consultar las existencias.'));return;}
    if(!meds.length){list.append(make('p','schedule-message','Agrega medicamentos para ver su inventario.'));return;}
    meds.forEach(med=>{
      const low=med.stock<=med.minStock;
      const panel=make('article','info-panel');
      panel.append(make('span','eyebrow',low?'REPOSICIÓN NECESARIA':'EXISTENCIAS REGISTRADAS'));
      panel.append(make('h3','',med.name));
      panel.append(make('p','',`${med.stock} pastilla(s) · mínimo: ${med.minStock} · ${med.doseQuantity} por toma`));
      panel.append(make('p','',`Tratamiento: ${med.startDate} a ${endDate(med)}`));
      if (low) panel.append(make('p','product-note','Nivel mínimo alcanzado. Revisa opciones para reponerlo.'));
      const actions=make('div','action-row');
      const replenish=make('button','btn btn-blue','Actualizar cantidad');replenish.type='button';
      replenish.addEventListener('click',()=>updateStock(med));
      const edit=make('button','btn btn-outline','Editar');edit.type='button';edit.addEventListener('click',()=>editMed(med.id));
      const remove=make('button','btn btn-outline','Eliminar');remove.type='button';remove.addEventListener('click',()=>deleteMed(med));
      actions.append(replenish,edit,remove);panel.append(actions);
      if (low) {const link=make('a','text-link','Consultar catálogo de medicamentos →');link.href='medicamentos.html';panel.append(link);}
      list.append(panel);
    });
  }
  function render(){
    const warning=$('userWarning');if(warning)warning.hidden=Boolean(user());
    form.querySelectorAll('input,select,button').forEach(item=>item.disabled=!user()||loading);
    if($('notificationsEnable'))$('notificationsEnable').textContent=('Notification' in window && Notification.permission==='granted')?'Notificaciones activadas':'Activar notificaciones';
    clock();renderToday();renderWeek();renderStock();
  }
  function clearForm(){
    editing=null;form.reset();
    $('medStart').value=iso(new Date());
    $('medSubmit').textContent='Registrar en mi pastillero';
    $('cancelMedEdit').hidden=true;
  }
  function editMed(id){
    const med=meds.find(m=>m.id===id);if(!med)return;
    editing=id;
    $('medName').value=med.name;$('medTime').value=med.time;$('medInterval').value=String(med.interval);
    $('medDoseQuantity').value=med.doseQuantity;$('medStock').value=med.stock;$('medMinStock').value=med.minStock;
    $('medStart').value=med.startDate;$('medDuration').value=med.durationDays;$('medCompartment').value=med.compartment;
    form.querySelectorAll('input[name="days"]').forEach(box=>box.checked=med.days.includes(box.value));
    $('medSubmit').textContent='Guardar cambios';$('cancelMedEdit').hidden=false;
    form.scrollIntoView({behavior:'smooth',block:'start'});$('medName').focus();
  }
  async function deleteMed(med){
    if(!confirm(`¿Eliminar el tratamiento de "${med.name}" y su historial de tomas?`))return;
    try {await api(`/api/meds/${encodeURIComponent(med.id)}`,'DELETE');
      if(editing===med.id)clearForm();notice('Medicamento eliminado.');await load();}
    catch(err){notice(err.message,true);}
  }
  async function updateStock(med){
    const input=prompt(`¿Cuántas pastillas de "${med.name}" tienes ahora?`,String(med.stock));
    if(input===null)return;
    const n=Number(input);
    if(!Number.isInteger(n)||n<0||n>100000)return notice('Ingresa una cantidad entera de 0 a 100000.',true);
    try {await api(`/api/meds/${encodeURIComponent(med.id)}/stock`,'PATCH',{stock:n});
      await load();notice(`Existencias actualizadas: ${n} pastillas.`);}
    catch(err){notice(err.message,true);}
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!user())return notice('Inicia sesión para registrar tus medicamentos.',true);
    const data={name:$('medName').value.trim(),time:$('medTime').value,interval:Number($('medInterval').value),
      days:[...form.querySelectorAll('input[name="days"]:checked')].map(x=>x.value),
      doseQuantity:Number($('medDoseQuantity').value),stock:Number($('medStock').value),minStock:Number($('medMinStock').value),
      startDate:$('medStart').value,durationDays:Number($('medDuration').value),compartment:$('medCompartment').value};
    if(!data.days.length)return notice('Selecciona al menos un día.',true);
    $('medSubmit').disabled=true;
    try {await api(editing?`/api/meds/${encodeURIComponent(editing)}`:'/api/meds',editing?'PUT':'POST',data);
      clearForm();await load();notice('Tratamiento e inventario guardados correctamente.');}
    catch(err){notice(err.message,true);}
    finally{$('medSubmit').disabled=false;}
  });
  $('cancelMedEdit')?.addEventListener('click',clearForm);
  async function markTaken(dose,taken){
    try {
      const result=await api('/api/doses','POST',{medId:dose.medId,date:dose.date,time:dose.time,taken});
      await load();
      if(active && doseKey(active)===doseKey(dose)){stopSound();active=null;$('alarmOverlay').classList.remove('active');nextAlarm();}
      notice(taken?`Toma confirmada: se descontaron ${dose.doseQuantity} pastilla(s).${result.lowStock?' Quedan pocas existencias; revisa tu inventario.':''}`:'Confirmación deshecha: se restauró la cantidad en el inventario.');
    }catch(err){notice(err.message,true);}
  }
  function beep(){
    try {
      if(!audio)audio=new (window.AudioContext||window.webkitAudioContext)();
      if(audio.state==='suspended')audio.resume();
      const start=audio.currentTime;
      [0,.23,.46].forEach(offset=>{
        const osc=audio.createOscillator(),vol=audio.createGain();osc.type='sine';
        osc.frequency.setValueAtTime(750,start+offset);
        vol.gain.setValueAtTime(.0001,start+offset);
        vol.gain.exponentialRampToValueAtTime(.09,start+offset+.03);
        vol.gain.exponentialRampToValueAtTime(.0001,start+offset+.17);
        osc.connect(vol);vol.connect(audio.destination);
        osc.start(start+offset);osc.stop(start+offset+.18);
      });
    }catch{}
  }
  function startSound(){beep();clearInterval(soundTimer);soundTimer=setInterval(beep,3500);}
  function stopSound(){clearInterval(soundTimer);soundTimer=null;}
  function nextAlarm(){
    if(active||!alarmQueue.length)return;
    active=alarmQueue.shift();
    $('alarmMedName').textContent=active.name;
    $('alarmMedMeta').textContent=`${active.time} · ${active.doseQuantity} pastilla(s) · ${active.date}`;
    $('alarmOverlay').classList.add('active');startSound();
  }
  function showAlarm(dose){
    if(alarmQueue.some(d=>doseKey(d)===doseKey(dose))||active&&doseKey(active)===doseKey(dose))return;
    alarmQueue.push(dose);nextAlarm();
    if('Notification' in window&&Notification.permission==='granted'){
      try{const note=new Notification('VitaCare · Recordatorio',{body:`${dose.name} · ${dose.time}`,icon:'img/logo.jpeg'});
        note.onclick=()=>{window.focus();note.close();};}catch{}
    }
  }
  function checkAlarms(){
    if(!user())return;
    const now=new Date(),nowMin=now.getHours()*60+now.getMinutes();
    const snoozed=JSON.parse(sessionStorage.getItem('vc_snoozed')||'{}');
    const today=scheduled(now);
    for(const dose of today){
      const key=doseKey(dose);
      if(hasTaken(dose))continue;
      if(snoozed[key]){
        if(Date.now()>=Number(snoozed[key])){delete snoozed[key];showAlarm(dose);}
        continue;
      }
      const delta=nowMin-(Number(dose.time.slice(0,2))*60+Number(dose.time.slice(3)));
      if(delta<0||delta>3)continue;
      const notificationKey=`vc_alarm_${user().gmail}_${key}`;
      if(localStorage.getItem(notificationKey))continue;
      localStorage.setItem(notificationKey,String(Date.now()));showAlarm(dose);
    }
    sessionStorage.setItem('vc_snoozed',JSON.stringify(snoozed));
  }
  $('confirmAlarm')?.addEventListener('click',()=>{if(active)markTaken(active,true);});
  $('snoozeAlarm')?.addEventListener('click',()=>{
    if(!active)return;
    const snoozed=JSON.parse(sessionStorage.getItem('vc_snoozed')||'{}');
    snoozed[doseKey(active)]=Date.now()+10*60000;
    sessionStorage.setItem('vc_snoozed',JSON.stringify(snoozed));
    stopSound();active=null;$('alarmOverlay').classList.remove('active');notice('Alarma pospuesta por 10 minutos.');nextAlarm();
  });
  $('notificationsEnable')?.addEventListener('click',async()=>{
    if(!('Notification' in window))return notice('Este navegador no permite notificaciones.',true);
    if(!window.isSecureContext)return notice('Las notificaciones requieren HTTPS o localhost.',true);
    const permission=await Notification.requestPermission();
    notice(permission==='granted'?'Notificaciones activadas (con la página abierta).':'Permite notificaciones desde el navegador.',permission!=='granted');
    beep();render();
  });
  $('testAlarm')?.addEventListener('click',()=>{beep();notice('Se reprodujo un sonido de prueba si el navegador lo permite.');});
  function showMigration(){
    const button=$('importLocalMeds');
    if(!button||!user())return;
    const key=`vitacare_meds_${user().gmail}`;
    let old=[];try{old=JSON.parse(localStorage.getItem(key)||'[]');}catch{}
    button.hidden=!Array.isArray(old)||!old.length;
    button.onclick=async()=>{
      if(!confirm('¿Importar los medicamentos antiguos guardados en este navegador?'))return;
      let imported=0;
      for(const item of old){
        if(!item.name||!item.time||!item.days?.length)continue;
        try {await api('/api/meds','POST',{name:item.name,time:item.time,interval:Number(item.interval),days:item.days,
          stock:0,doseQuantity:1,minStock:3,startDate:iso(new Date()),durationDays:30,compartment:'Semanal'});imported++;}
        catch(err){notice(err.message,true);}
      }
      if(imported===old.length)localStorage.removeItem(key);
      await load();notice(`${imported} medicamento(s) importado(s). Revisa y completa sus existencias.`);
    };
  }
  clearForm();
  if(window.VitaCareAuth?.ready)window.VitaCareAuth.ready.then(load);else load();
  document.addEventListener('vitacare:session',load);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();checkAlarms();}});
  setInterval(()=>{clock();renderToday();checkAlarms();},15000);
})();
