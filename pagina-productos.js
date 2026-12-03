
(function () {
  'use strict';
  const imagen = document.getElementById('pillboxImage');
  const aviso = document.getElementById('productViewEmpty');
  const descripcion = document.getElementById('viewDescription');
  const opciones = document.querySelectorAll('[data-view-index]');
  const nombres = ['Vista Frontal / Cerrado', 'Vista Abierta', 'Vista de Detalle'];
  if (!imagen || !opciones.length) return;

  function cambiarVista(indice) {
    const opcion = document.querySelector(`[data-view-index="${indice}"]`);
    if (!opcion) return;
    const ruta = opcion.dataset.image;
    const nombre = nombres[indice];
    if (descripcion) descripcion.textContent = 'Mostrando: ' + nombre;
    opciones.forEach(function (boton) {
      const seleccionada = boton === opcion;
      boton.classList.toggle('selected', seleccionada);
      boton.setAttribute('aria-pressed', String(seleccionada));
    });
    imagen.hidden = true;
    if (aviso) {
      aviso.hidden = false;
      aviso.querySelector('small').textContent = 'Fotografía pendiente: ' + ruta;
    }
    imagen.onload = function () {
      imagen.hidden = false;
      if (aviso) aviso.hidden = true;
    };
    imagen.onerror = function () {
      imagen.hidden = true;
      if (aviso) aviso.hidden = false;
    };
    imagen.alt = nombre + ' del pastillero';
    imagen.src = ruta;
  }
  opciones.forEach(function (opcion) {
    opcion.addEventListener('click', function () {
      cambiarVista(Number(opcion.dataset.viewIndex));
    });
  });
  cambiarVista(0);

  const agregar = document.querySelector('[data-action="quick-cart"]');
  if (agregar) agregar.addEventListener('click', function () {
    window.VitaCareCart.addToCart('Pastillero Inteligente VitaCare', 'Pastilleros', 399, '');
  });
})();
