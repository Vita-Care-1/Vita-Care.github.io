
(() => {
  'use strict';
  const button = document.getElementById('addToCartBtn');
  if (!button) return;
  button.addEventListener('click', () => {
    const amount = Math.min(10, Math.max(1, Math.floor(Number(document.getElementById('quantity')?.value) || 1)));
    window.VitaCareCart.addToCart('Pastillero Inteligente VitaCare', 'Pastilleros', 399, '📅', amount);
  });
})();
