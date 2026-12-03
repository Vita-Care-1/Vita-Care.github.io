
(() => {
  'use strict';
  const container = document.getElementById('cart-items-container');
  if (!container) return;
  const cart = window.VitaCareCart;
  const $ = id => document.getElementById(id);
  const money = n => '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' MXN';
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function totals(items) {
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const base = total / 1.16;
    return { total, base, iva: total - base };
  }
  function qtyControls(item, items) {
    const controls = el('div', 'cart-item-controls');
    function change(amount) {
      cart.writeCart(items.map(x => x.name === item.name ? { ...x, quantity: amount } : x));
    }
    const minus = el('button', 'cart-qty-btn', '−'); minus.type = 'button';
    minus.setAttribute('aria-label', `Restar una unidad de ${item.name}`); minus.disabled = item.quantity <= 1;
    minus.addEventListener('click', () => change(item.quantity - 1));
    const number = el('span', 'cart-qty-display', String(item.quantity));
    number.setAttribute('aria-label', `Cantidad: ${item.quantity}`);
    const plus = el('button', 'cart-qty-btn', '+'); plus.type = 'button';
    plus.setAttribute('aria-label', `Sumar una unidad de ${item.name}`); plus.disabled = item.quantity >= 50;
    plus.addEventListener('click', () => change(item.quantity + 1));
    const remove = el('button', 'cart-remove', 'Quitar'); remove.type = 'button';
    remove.setAttribute('aria-label', `Quitar ${item.name}`);
    remove.addEventListener('click', () => cart.writeCart(items.filter(x => x.name !== item.name)));
    controls.append(minus, number, plus, remove);
    return controls;
  }
  function renderCart() {
    container.replaceChildren();
    const items = cart.readCart();
    const sums = totals(items);
    if (!items.length) {
      const empty = el('div', 'cart-empty');
      empty.append(el('div','cart-empty-symbol','🛍️'));
      empty.append(el('h3', '', 'Tu carrito está esperando'));
      empty.append(el('p','cart-empty-description','Explora los productos de VitaCare y agrega tus favoritos.'));
      const link = el('a','btn btn-green','Ver productos'); link.href = 'producto.html'; empty.append(link);
      container.append(empty);
    }
    items.forEach(item => {
      const row = el('article', 'cart-item-row');
      const picture = el('div', 'cart-item-picture');
      if (typeof item.icon === 'string' && /^img\/[\w/.-]+\.(?:jpeg|jpg|png|webp)$/.test(item.icon)) {
        const image = document.createElement('img'); image.src = item.icon; image.alt = item.name;
        picture.append(image);
      } else picture.textContent = item.icon || '📦';
      const text = el('div', 'cart-item-details');
      text.append(el('small','cart-item-meta',item.category));
      text.append(el('h4','cart-item-name',item.name));
      text.append(el('p','cart-item-price',`${money(item.price)} por unidad`));
      text.append(qtyControls(item,items));
      const lineTotal = el('strong','cart-line-total', money(item.price * item.quantity));
      row.append(picture,text,lineTotal); container.append(row);
    });
    $('subtotal-val').textContent = money(sums.base);
    $('iva-val').textContent = money(sums.iva);
    $('total-val').textContent = money(sums.total);
    $('cartItemsLabel') && ($('cartItemsLabel').textContent = `${items.reduce((a, i) => a + i.quantity, 0)} artículo(s)`);
    $('clearCartBtn') && ($('clearCartBtn').hidden = !items.length);
    const ticketBtn = document.querySelector('[data-action="ticket"]');
    if (ticketBtn) ticketBtn.disabled = items.length === 0;
    const note = $('cartSyncHint');
    if (note) note.textContent = window.VitaCareAuth?.user
      ? 'Tu carrito se guarda en tu cuenta y se sincroniza con otros dispositivos.'
      : 'Inicia sesión para guardar tu carrito y verlo en otros dispositivos.';
    cart.updateCartBadge();
  }
  function generateTicket() {
    const items = cart.readCart();
    if (!items.length) return;
    const sums = totals(items);
    const rand = window.crypto?.getRandomValues ? window.crypto.getRandomValues(new Uint32Array(1))[0] % 1000000 : Date.now() % 1000000;
    $('ticket-id').textContent = '#VC-' + String(rand).padStart(6, '0');
    $('ticket-date').textContent = new Date().toLocaleString('es-MX', { dateStyle:'medium', timeStyle:'short' });
    const list = $('ticket-items-list'); list.replaceChildren();
    items.forEach(item => {
      const line = el('div','ticket-line');
      line.append(el('span', '', `${item.quantity} × ${item.name}`));
      line.append(el('span', '', money(item.quantity * item.price)));
      list.append(line);
    });
    $('ticket-subtotal').textContent = money(sums.base);
    $('ticket-iva').textContent = money(sums.iva);
    $('ticket-total').textContent = money(sums.total);
    $('ticket-section').hidden = false;
    $('ticket-section').scrollIntoView({ behavior: 'smooth', block:'start' });
  }
  document.querySelector('[data-action="ticket"]')?.addEventListener('click', generateTicket);
  document.querySelector('[data-action="print"]')?.addEventListener('click', () => window.print());
  $('clearCartBtn')?.addEventListener('click', () => {
    if (confirm('¿Seguro que deseas vaciar todo el carrito?')) cart.writeCart([]);
  });
  document.addEventListener('vitacare:cart-changed', renderCart);
  document.addEventListener('vitacare:session', () => window.setTimeout(renderCart, 0));
  cart.ready.then(renderCart).catch(renderCart);
  renderCart();
})();
