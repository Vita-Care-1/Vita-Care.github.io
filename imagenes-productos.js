
document.querySelectorAll('.product-photo').forEach(function (imagen) {
  const ruta = imagen.dataset.src.trim();
  if (!ruta) return;
  imagen.onload = function () {
    imagen.hidden = false;
    const aviso = imagen.parentElement.querySelector('.image-hint');
    if (aviso) aviso.hidden = true;
  };
  imagen.onerror = function () {
    imagen.hidden = true;
  };
  imagen.src = ruta;
});
