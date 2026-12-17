/* ============================================================
   Mokka Store — логика мини-приложения Telegram
   Работает на Telegram WebApp SDK, данные берёт из /api магазина.
   ============================================================ */
(() => {
  "use strict";

  const tg = window.Telegram?.WebApp;
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const state = {
    shop: { name: "Mokka Store", tagline: "", support: "", delivery_price: 299, free_delivery_from: 3000 },
    categories: [],
    products: [],
    cart: { items: [], count: 0, subtotal: 0, delivery: 0, total: 0, free_delivery_from: 3000, delivery_price: 299 },
    orders: [],
    mode: "api",
    tab: "menu",
    category: null,
    query: "",
    product: null,
    qty: 1,
    checkoutStep: 1,
    checkoutData: { name: "", phone: "", address: "", comment: "" },
    ordersLoaded: false,
  };

  const money = (value) => `${Number(value || 0).toLocaleString("ru-RU")} ₽`;

  /* ---------- режим без сервера (GitHub Pages): каталог из data.json ---------- */
  const CART_KEY = "mokka_cart";
  const ORDERS_KEY = "mokka_orders";

  function readStaticCart() {
    try {
      return JSON.parse(localStorage.getItem(CART_KEY) || "{}") || {};
    } catch (error) {
      return {};
    }
  }

  function writeStaticCart(map) {
    localStorage.setItem(CART_KEY, JSON.stringify(map));
  }

  function staticCartState() {
    const map = readStaticCart();
    const items = [];
    let subtotal = 0;
    for (const product of state.products) {
      const qty = Number(map[product.id] || 0);
      if (qty <= 0) continue;
      const sum = product.price * qty;
      subtotal += sum;
      items.push({ id: product.id, title: product.title, price: product.price, qty, sum, photo: product.photo, badge: product.badge });
    }
    const freeFrom = state.shop.free_delivery_from || 3000;
    const deliveryPrice = state.shop.delivery_price || 299;
    const delivery = items.length === 0 || subtotal >= freeFrom ? 0 : deliveryPrice;
    return {
      items,
      count: items.reduce((acc, item) => acc + item.qty, 0),
      subtotal,
      delivery,
      total: subtotal + delivery,
      free_delivery_from: freeFrom,
      delivery_price: deliveryPrice,
    };
  }

  async function loadStaticBootstrap() {
    const response = await fetch("data.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("data.json не найден");
    const data = await response.json();
    state.mode = "static";
    state.shop = data.shop;
    state.categories = data.categories;
    state.products = data.products;
    state.cart = staticCartState();
  }

  function readStaticOrders() {
    try {
      return JSON.parse(localStorage.getItem(ORDERS_KEY) || "[]") || [];
    } catch (error) {
      return [];
    }
  }

  function pushStaticOrder(order) {
    const orders = readStaticOrders();
    orders.unshift(order);
    localStorage.setItem(ORDERS_KEY, JSON.stringify(orders.slice(0, 20)));
  }
  const initials = (title) => title.trim().charAt(0).toUpperCase();

  /* -------------------------------------------------- Telegram SDK */
  function initTelegram() {
    if (!tg || !tg.initData) {
      // открыто в обычном браузере: тему берём из настроек системы
      applyTheme();
      return;
    }
    tg.ready();
    tg.expand();
    applyTheme();
    tg.onEvent("themeChanged", applyTheme);
    try {
      tg.setHeaderColor("#24170F");
      tg.setBackgroundColor(getComputedStyle(document.body).backgroundColor);
    } catch (error) {
      /* старые клиенты могут не поддерживать */
    }
  }

  function applyTheme() {
    const insideTelegram = Boolean(tg?.initData);
    const dark = insideTelegram
      ? tg?.colorScheme === "dark"
      : Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }

  function haptic(type = "light") {
    try {
      if (type === "success" || type === "error" || type === "warning") {
        tg?.HapticFeedback.notificationOccurred(type);
      } else {
        tg?.HapticFeedback.impactOccurred(type);
      }
    } catch (error) {
      /* нет поддержки — не страшно */
    }
  }

  /* -------------------------------------------------- сеть */
  async function api(path, { method = "GET", body } = {}) {
    const response = await fetch(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Init-Data": tg?.initData || "",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.payload = data;
      throw error;
    }
    return data;
  }

  /* -------------------------------------------------- тост */
  let toastTimer = null;
  function toast(message) {
    const node = $("#toast");
    node.textContent = message;
    node.classList.add("toast--visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("toast--visible"), 2100);
  }

  /* -------------------------------------------------- вкладки */
  function setTab(tab, syncHash = true) {
    state.tab = tab;
    document.body.dataset.activeTab = tab;
    if (syncHash) history.replaceState(null, "", `#${tab}`);
    $$(".view").forEach((view) => {
      view.hidden = view.dataset.view !== tab;
    });
    $$(".tab").forEach((button) => {
      button.classList.toggle("tab--active", button.dataset.tab === tab);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (tab === "orders" && !state.ordersLoaded) loadOrders();
    if (tg?.MainButton) tg.MainButton.hide();
  }

  /* -------------------------------------------------- каталог */
  function renderChips() {
    const container = $("#chips");
    const items = [{ id: null, emoji: "✨", title: "Всё" }, ...state.categories];
    container.innerHTML = items
      .map(
        (category) => `
        <button class="chip ${state.category === category.id ? "chip--active" : ""}"
                data-category="${category.id ?? ""}">
          <span class="chip__emoji">${category.emoji || "📦"}</span>${escapeHtml(category.title)}
        </button>`
      )
      .join("");
  }

  function visibleProducts() {
    const query = state.query.trim().toLowerCase();
    return state.products.filter((product) => {
      const inCategory = state.category === null || product.category_id === state.category;
      const inQuery =
        !query ||
        product.title.toLowerCase().includes(query) ||
        product.description.toLowerCase().includes(query);
      return inCategory && inQuery;
    });
  }

  function cardTemplate(product) {
    const badge = product.badge
      ? `<span class="card__badge ${product.badge.includes("%") ? "card__badge--sale" : ""}">${escapeHtml(product.badge)}</span>`
      : "";
    const old = product.old_price > product.price ? `<span class="card__old">${money(product.old_price)}</span>` : "";
    return `
      <article class="card" data-product="${product.id}">
        <div class="card__media">
          ${product.photo ? `<img src="${product.photo}" alt="${escapeHtml(product.title)}" loading="lazy" />` : ""}
          ${badge}
        </div>
        <div class="card__body">
          <h3 class="card__title">${escapeHtml(product.title)}</h3>
          <div class="card__foot">
            <div class="card__prices">
              <span class="card__price">${money(product.price)}</span>
              ${old}
            </div>
            <button class="card__add" data-add="${product.id}" aria-label="В корзину">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
                <path d="M12 5v14M5 12h14"/>
              </svg>
            </button>
          </div>
        </div>
      </article>`;
  }

  function renderGrid() {
    const products = visibleProducts();
    const grid = $("#grid");
    const empty = $("#empty-menu");
    const title = state.category === null ? "Витрина" : (state.categories.find((c) => c.id === state.category)?.title ?? "Витрина");

    $("#catalog-title").textContent = state.query ? "Результаты поиска" : title;
    $("#catalog-count").textContent = `${products.length} ${plural(products.length, "товар", "товара", "товаров")}`;

    if (!products.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    grid.innerHTML = products.map(cardTemplate).join("");
  }

  function renderSkeletons() {
    $("#grid").innerHTML = Array.from({ length: 6 })
      .map(
        () => `
        <article class="card skeleton">
          <div class="card__media"></div>
          <div class="card__body">
            <div class="skeleton-line"></div>
            <div class="skeleton-line skeleton-line--short"></div>
          </div>
        </article>`
      )
      .join("");
  }

  /* -------------------------------------------------- корзина */
  function renderCart() {
    const cart = state.cart;
    const body = $("#cart-body");
    $("#cart-clear").hidden = cart.items.length === 0;

    if (!cart.items.length) {
      body.innerHTML = `
        <div class="empty">
          <div class="empty__art">🧺</div>
          <p class="empty__title">Корзина пуста</p>
          <p class="empty__text">Загляните на витрину — там кофе, десерты и посуда</p>
          <button class="primary-btn" data-goto="menu">На витрину</button>
        </div>`;
      return;
    }

    const remaining = Math.max(0, cart.free_delivery_from - cart.subtotal);
    const progress = Math.min(100, Math.round((cart.subtotal / cart.free_delivery_from) * 100));
    const deliveryBar = remaining
      ? `<div class="delivery-bar">
           Добавьте ещё ${money(remaining)} — и доставка бесплатно
           <div class="delivery-bar__track"><div class="delivery-bar__fill" style="width:${progress}%"></div></div>
         </div>`
      : `<div class="delivery-bar">🎉 Доставка бесплатно — отличный выбор!</div>`;

    body.innerHTML = `
      <div class="cart-list">
        ${cart.items
          .map(
            (item) => `
          <div class="cart-item">
            ${item.photo ? `<img class="cart-item__img" src="${item.photo}" alt="" loading="lazy" />` : `<div class="cart-item__img"></div>`}
            <div class="cart-item__info">
              <p class="cart-item__title">${escapeHtml(item.title)}</p>
              <span class="cart-item__price">${money(item.price)}</span>
            </div>
            <div class="cart-item__right">
              <span class="cart-item__sum">${money(item.sum)}</span>
              <div class="stepper">
                <button data-qty="${item.id}" data-delta="-1" aria-label="Меньше">−</button>
                <span>${item.qty}</span>
                <button data-qty="${item.id}" data-delta="1" aria-label="Больше">+</button>
              </div>
            </div>
          </div>`
          )
          .join("")}
      </div>
      ${deliveryBar}
      <div class="summary">
        <div class="summary__row"><span>Товары</span><strong>${money(cart.subtotal)}</strong></div>
        <div class="summary__row"><span>Доставка</span><strong>${cart.delivery ? money(cart.delivery) : '<span class="summary__free">бесплатно</span>'}</strong></div>
        <div class="summary__row summary__row--total"><span>Итого</span><span>${money(cart.total)}</span></div>
      </div>
      <button class="primary-btn" id="cart-checkout">Оформить заказ · ${money(cart.total)}</button>`;
  }

  /* -------------------------------------------------- заказы */
  async function loadOrders(force = false) {
    if (state.mode === "static") {
      state.orders = readStaticOrders();
      state.ordersLoaded = true;
      renderOrders();
      return;
    }
    try {
      const data = await api("/api/orders");
      state.orders = data.orders;
      state.ordersLoaded = true;
      renderOrders();
    } catch (error) {
      if (!force) $("#orders-body").innerHTML = `<div class="empty"><div class="empty__art">😕</div><p class="empty__title">Не удалось загрузить</p><p class="empty__text">Потяните вкладку ещё раз</p></div>`;
    }
  }

  function renderOrders() {
    const body = $("#orders-body");
    if (!state.orders.length) {
      body.innerHTML = `
        <div class="empty">
          <div class="empty__art">📦</div>
          <p class="empty__title">Заказов пока нет</p>
          <p class="empty__text">Первый заказ — самый приятный</p>
          <button class="primary-btn" data-goto="menu">Выбрать кофе</button>
        </div>`;
      return;
    }
    body.innerHTML = state.orders
      .map((order) => {
        const statusClass = `status--${order.status}`;
        return `
        <article class="order-card">
          <div class="order-card__head">
            <div>
              <div class="order-card__number">Заказ ${order.number}</div>
              <div class="order-card__date">${formatDate(order.created_at)}</div>
            </div>
            <span class="status ${statusClass}">${escapeHtml(order.status_title)}</span>
          </div>
          <div class="order-card__items">
            ${order.items
              .map(
                (item) =>
                  `<div class="order-card__item"><span>${escapeHtml(item.title)} × ${item.qty}</span><span>${money(item.sum)}</span></div>`
              )
              .join("")}
          </div>
          <div class="order-card__total"><span>Итого</span><span>${money(order.total)}</span></div>
        </article>`;
      })
      .join("");
  }

  function renderAbout() {
    $("#about-name").textContent = state.shop.name;
    $("#about-tagline").textContent = state.shop.tagline;
    $("#about-delivery").textContent = `${money(state.shop.delivery_price)}, бесплатно от ${money(state.shop.free_delivery_from)}`;
    $("#about-support").textContent = state.shop.support;
    $("#hero-delivery").textContent = `Доставка ${money(state.shop.delivery_price)}, бесплатно от ${money(state.shop.free_delivery_from)}`;
    $("#shop-name").textContent = state.shop.name;
    $("#shop-tagline").textContent = state.shop.tagline;
    document.title = state.shop.name;
  }

  function updateBadge() {
    const badge = $("#badge-cart");
    const count = state.cart.count || 0;
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? "99+" : String(count);
  }

  /* -------------------------------------------------- карточка товара */
  function openSheet(productId) {
    const product = state.products.find((item) => item.id === productId);
    if (!product) return;
    state.product = product;
    state.qty = 1;
    haptic("light");

    const inCart = state.cart.items.find((item) => item.id === product.id)?.qty || 0;
    $("#sheet-body").innerHTML = `
      <div class="product-hero">
        ${product.photo ? `<img src="${product.photo}" alt="${escapeHtml(product.title)}" />` : ""}
        ${product.badge ? `<span class="product-hero__badge">${escapeHtml(product.badge)}</span>` : ""}
      </div>
      <div class="product-body">
        <h2 class="product-title">${escapeHtml(product.title)}</h2>
        <p class="product-desc">${escapeHtml(product.description)}</p>
        <div class="product-foot">
          <div>
            <span class="product-price">${money(product.price)}</span>
            ${product.old_price > product.price ? `<span class="product-old">${money(product.old_price)}</span>` : ""}
          </div>
          ${inCart ? `<span class="summary__row" style="padding:0;font-size:12px">в корзине: ${inCart}</span>` : ""}
        </div>
        <div class="product-actions">
          <div class="stepper">
            <button data-sheet-delta="-1" aria-label="Меньше">−</button>
            <span id="sheet-qty">${state.qty}</span>
            <button data-sheet-delta="1" aria-label="Больше">+</button>
          </div>
          <button class="primary-btn" id="sheet-add" style="margin-top:0">Добавить · ${money(product.price)}</button>
        </div>
      </div>`;

    const sheet = $("#sheet");
    sheet.hidden = false;
    document.body.style.overflow = "hidden";
    if (tg?.BackButton) {
      tg.BackButton.show();
      tg.BackButton.onClick(closeSheet);
    }
  }

  function closeSheet() {
    $("#sheet").hidden = true;
    document.body.style.overflow = "";
    state.product = null;
    if (tg?.BackButton && $("#checkout").hidden) tg.BackButton.hide();
  }

  function updateSheetQty() {
    const label = $("#sheet-qty");
    if (!label || !state.product) return;
    label.textContent = state.qty;
    const button = $("#sheet-add");
    if (button) button.textContent = `Добавить · ${money(state.product.price * state.qty)}`;
  }

  /* -------------------------------------------------- корзина: действия */
  async function setQty(productId, qty) {
    if (state.mode === "static") {
      const map = readStaticCart();
      if (qty <= 0) delete map[productId];
      else map[productId] = qty;
      writeStaticCart(map);
      state.cart = staticCartState();
      renderCart();
      updateBadge();
      if (state.tab === "menu") renderGrid();
      return;
    }

    const previous = JSON.parse(JSON.stringify(state.cart));
    try {
      const cart = await api("/api/cart", { method: "POST", body: { product_id: productId, qty } });
      state.cart = cart;
    } catch (error) {
      state.cart = previous;
      toast("Не удалось обновить корзину");
      haptic("error");
    }
    renderCart();
    updateBadge();
    if (state.tab === "menu") renderGrid();
  }

  async function addProduct(productId, qty = 1) {
    const current = state.cart.items.find((item) => item.id === productId)?.qty || 0;
    haptic("medium");
    await setQty(productId, current + qty);
    const product = state.products.find((item) => item.id === productId);
    toast(`${product ? product.title : "Товар"} — в корзине`);
  }

  async function clearCart() {
    if (state.mode === "static") {
      writeStaticCart({});
      state.cart = staticCartState();
      renderCart();
      updateBadge();
      toast("Корзина очищена");
      haptic("warning");
      return;
    }
    try {
      state.cart = await api("/api/cart/clear", { method: "POST" });
      renderCart();
      updateBadge();
      toast("Корзина очищена");
      haptic("warning");
    } catch (error) {
      toast("Не получилось очистить");
    }
  }

  /* -------------------------------------------------- оформление */
  // внутри Telegram кнопку рисует MainButton, в браузере — обычная кнопка в форме
  function hasTelegramButton() {
    return Boolean(tg && tg.initData && tg.MainButton && typeof tg.MainButton.show === "function");
  }

  function stepButtonTemplate() {
    if (hasTelegramButton()) return "";
    const label = state.checkoutStep === 1 ? "Далее" : `Оформить · ${money(state.cart.total)}`;
    return `<button class="primary-btn" id="checkout-next">${label}</button>`;
  }

  function openCheckout() {
    if (!state.cart.items.length) {
      toast("Корзина пуста");
      return;
    }
    haptic("medium");
    state.checkoutStep = 1;
    const user = tg?.initDataUnsafe?.user;
    if (user) {
      state.checkoutData.name = state.checkoutData.name || `${user.first_name || ""}`.trim();
    }
    $("#checkout").hidden = false;
    document.body.style.overflow = "hidden";
    renderCheckout();
    if (tg?.BackButton) {
      tg.BackButton.show();
      tg.BackButton.onClick(closeCheckout);
    }
  }

  function closeCheckout() {
    $("#checkout").hidden = true;
    document.body.style.overflow = "";
    if (tg?.MainButton) tg.MainButton.hide();
    if (tg?.BackButton && $("#sheet").hidden) tg.BackButton.hide();
  }

  function renderCheckout() {
    const step = state.checkoutStep;
    $("#checkout-step").textContent = `${step} / 2`;
    const data = state.checkoutData;

    if (step === 1) {
      $("#checkout-body").innerHTML = `
        <p class="section-title" style="font-size:17px;margin-bottom:12px">Как с вами связаться?</p>
        <div class="field" id="field-name">
          <label for="inp-name">Имя</label>
          <input id="inp-name" value="${escapeAttr(data.name)}" placeholder="Иван" autocomplete="name" />
          <div class="field__hint" id="hint-name"></div>
        </div>
        <div class="field" id="field-phone">
          <label for="inp-phone">Телефон</label>
          <input id="inp-phone" value="${escapeAttr(data.phone)}" placeholder="+7 999 123-45-67" inputmode="tel" autocomplete="tel" />
          <div class="field__hint" id="hint-phone"></div>
        </div>
        <p class="footnote" style="text-align:left">Курьер позвонит перед доставкой — обычно в течение 15 минут после заказа.</p>
        ${stepButtonTemplate()}`;
    } else {
      $("#checkout-body").innerHTML = `
        <p class="section-title" style="font-size:17px;margin-bottom:12px">Куда привезти?</p>
        <div class="field" id="field-address">
          <label for="inp-address">Адрес</label>
          <textarea id="inp-address" placeholder="Улица, дом, квартира">${escapeAttr(data.address)}</textarea>
          <div class="field__hint" id="hint-address"></div>
        </div>
        <div class="field">
          <label for="inp-comment">Комментарий курьеру (необязательно)</label>
          <textarea id="inp-comment" placeholder="Домофон, подъезд, пожелания">${escapeAttr(data.comment)}</textarea>
        </div>
        <div class="checkout-summary">
          ${state.cart.items.map((item) => `<div class="checkout-summary__row"><span>${escapeHtml(item.title)} × ${item.qty}</span><span>${money(item.sum)}</span></div>`).join("")}
          <div class="checkout-summary__row"><span>Доставка</span><span>${state.cart.delivery ? money(state.cart.delivery) : "бесплатно"}</span></div>
          <div class="checkout-summary__row checkout-summary__row--total"><span>Итого</span><span>${money(state.cart.total)}</span></div>
        </div>
        ${stepButtonTemplate()}`;
    }

    updateMainButton();
  }

  function updateMainButton() {
    if (!hasTelegramButton()) return;
    const label = state.checkoutStep === 1 ? "Далее" : `Оформить · ${money(state.cart.total)}`;
    tg.MainButton.setParams({ text: label, color: "#24170F", text_color: "#FFFFFF", is_active: true });
    tg.MainButton.show();
    tg.MainButton.offClick(onMainButton);
    tg.MainButton.onClick(onMainButton);
  }

  function onMainButton() {
    if (!$("#checkout").hidden) {
      if (state.checkoutStep === 1) {
        if (!validateStepOne()) return;
        state.checkoutStep = 2;
        renderCheckout();
      } else {
        if (!validateStepTwo()) return;
        submitOrder();
      }
      return;
    }
  }

  function readCheckoutInputs() {
    const name = $("#inp-name");
    const phone = $("#inp-phone");
    const address = $("#inp-address");
    const comment = $("#inp-comment");
    if (name) state.checkoutData.name = name.value.trim();
    if (phone) state.checkoutData.phone = phone.value.trim();
    if (address) state.checkoutData.address = address.value.trim();
    if (comment) state.checkoutData.comment = comment.value.trim();
  }

  function markError(fieldId, hintId, message) {
    $(`#${fieldId}`).classList.toggle("field--error", Boolean(message));
    $(`#${hintId}`).textContent = message || "";
  }

  function validateStepOne() {
    readCheckoutInputs();
    let ok = true;
    if (state.checkoutData.name.length < 2) {
      markError("field-name", "hint-name", "Напишите, как к вам обращаться");
      ok = false;
    } else markError("field-name", "hint-name", "");

    const digits = state.checkoutData.phone.replace(/\D/g, "");
    if (digits.length < 10) {
      markError("field-phone", "hint-phone", "Нужен телефон из 10–11 цифр");
      ok = false;
    } else markError("field-phone", "hint-phone", "");

    if (!ok) haptic("error");
    return ok;
  }

  function validateStepTwo() {
    readCheckoutInputs();
    if (state.checkoutData.address.length < 5) {
      markError("field-address", "hint-address", "Укажите улицу и дом");
      haptic("error");
      return false;
    }
    markError("field-address", "hint-address", "");
    return true;
  }

  async function submitOrder() {
    readCheckoutInputs();

    if (state.mode === "static") {
      const telegram = window.Telegram?.WebApp;
      if (!telegram || typeof telegram.sendData !== "function") {
        toast("Заказ отправится, если открыть витрину кнопкой «🛍 Открыть витрину» в чате");
        return;
      }
      const payload = {
        type: "order",
        name: state.checkoutData.name,
        phone: state.checkoutData.phone,
        address: state.checkoutData.address,
        comment: state.checkoutData.comment,
        items: state.cart.items.map((item) => ({ id: item.id, qty: item.qty })),
      };
      const total = state.cart.total;
      const snapshot = state.cart.items.map((item) => ({ title: item.title, price: item.price, qty: item.qty, sum: item.sum }));
      telegram.sendData(JSON.stringify(payload));
      pushStaticOrder({
        number: "из чата",
        status: "new",
        status_title: "Отправлен боту",
        created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
        total,
        items: snapshot,
      });
      writeStaticCart({});
      state.cart = staticCartState();
      updateBadge();
      renderCart();
      closeCheckout();
      showSuccess({ number: "из чата", total }, true);
      haptic("success");
      return;
    }

    const button = hasTelegramButton() ? tg.MainButton : null;
    button?.setParams({ text: "Отправляем…", is_active: false });
    const localButton = document.querySelector("#checkout-next");
    if (localButton) {
      localButton.disabled = true;
      localButton.textContent = "Отправляем…";
    }
    try {
      const data = await api("/api/order", { method: "POST", body: state.checkoutData });
      state.cart = data.cart;
      updateBadge();
      renderCart();
      closeCheckout();
      showSuccess(data.order);
      state.ordersLoaded = false;
      haptic("success");
    } catch (error) {
      haptic("error");
      button?.setParams({ text: `Оформить · ${money(state.cart.total)}`, is_active: true });
      if (error.payload?.field) {
        const map = {
          name: ["field-name", "hint-name"],
          phone: ["field-phone", "hint-phone"],
          address: ["field-address", "hint-address"],
        };
        const target = map[error.payload.field];
        if (target) markError(target[0], target[1], "Проверьте это поле");
        toast("Проверьте данные заказа");
      } else if (error.status === 401) {
        toast("Откройте магазин из Telegram");
      } else {
        toast("Не удалось оформить заказ");
      }
    }
  }

  /* -------------------------------------------------- успех + конфетти */
  function showSuccess(order, staticMode = false) {
    $("#success-text").innerHTML = staticMode
      ? `Заказ на <strong>${money(order.total)}</strong> отправлен в бота.<br/>Номер и статус придут в чат — откройте переписку с магазином.`
      : `Заказ <strong>${order.number}</strong> на <strong>${money(order.total)}</strong> уже собираем.<br/>Менеджер свяжется с вами в течение 15 минут.`;
    $("#success").hidden = false;
    document.body.style.overflow = "hidden";
    launchConfetti();
    if (tg?.BackButton) tg.BackButton.hide();
  }

  function hideSuccess() {
    $("#success").hidden = true;
    document.body.style.overflow = "";
  }

  function launchConfetti() {
    const canvas = $("#confetti");
    const context = canvas.getContext("2d");
    if (!context) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * ratio;
    canvas.height = window.innerHeight * ratio;
    context.scale(ratio, ratio);

    const colors = ["#B9763B", "#E0A566", "#4CAF7D", "#F3E1CB", "#D2603A", "#7A4A27"];
    const pieces = Array.from({ length: 110 }, () => ({
      x: window.innerWidth / 2 + (Math.random() - 0.5) * 120,
      y: window.innerHeight * 0.34 + (Math.random() - 0.5) * 60,
      vx: (Math.random() - 0.5) * 9,
      vy: -Math.random() * 11 - 3,
      size: 5 + Math.random() * 7,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.28,
      life: 1,
    }));

    let frame = 0;
    const tick = () => {
      frame += 1;
      context.clearRect(0, 0, window.innerWidth, window.innerHeight);
      pieces.forEach((piece) => {
        piece.vy += 0.32;
        piece.vx *= 0.995;
        piece.x += piece.vx;
        piece.y += piece.vy;
        piece.rotation += piece.spin;
        piece.life -= 0.006;
        context.save();
        context.globalAlpha = Math.max(0, piece.life);
        context.translate(piece.x, piece.y);
        context.rotate(piece.rotation);
        context.fillStyle = piece.color;
        context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
        context.restore();
      });
      if (frame < 170) requestAnimationFrame(tick);
      else context.clearRect(0, 0, window.innerWidth, window.innerHeight);
    };
    tick();
  }

  /* -------------------------------------------------- утилиты */
  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, "&#39;");
  }
  function plural(count, one, few, many) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
  }
  function formatDate(raw) {
    const date = new Date(String(raw).replace(" ", "T") + "Z");
    if (Number.isNaN(date.getTime())) return raw;
    return date.toLocaleString("ru-RU", { day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" });
  }

  /* -------------------------------------------------- события */
  function bindEvents() {
    document.addEventListener("click", (event) => {
      const tab = event.target.closest("[data-tab]");
      if (tab) {
        haptic("light");
        setTab(tab.dataset.tab);
        return;
      }

      const goto = event.target.closest("[data-goto]");
      if (goto) {
        setTab(goto.dataset.goto);
        return;
      }

      const chip = event.target.closest("[data-category]");
      if (chip) {
        const raw = chip.dataset.category;
        state.category = raw === "" ? null : Number(raw);
        haptic("light");
        renderChips();
        renderGrid();
        return;
      }

      const add = event.target.closest("[data-add]");
      if (add) {
        event.stopPropagation();
        addProduct(Number(add.dataset.add), 1);
        return;
      }

      const card = event.target.closest("[data-product]");
      if (card) {
        openSheet(Number(card.dataset.product));
        return;
      }

      const step = event.target.closest("[data-qty]");
      if (step) {
        const id = Number(step.dataset.qty);
        const delta = Number(step.dataset.delta);
        const item = state.cart.items.find((entry) => entry.id === id);
        if (!item) return;
        haptic("light");
        setQty(id, Math.max(0, item.qty + delta));
        return;
      }

      const sheetDelta = event.target.closest("[data-sheet-delta]");
      if (sheetDelta) {
        state.qty = Math.min(20, Math.max(1, state.qty + Number(sheetDelta.dataset.sheetDelta)));
        haptic("light");
        updateSheetQty();
        return;
      }

      if (event.target.closest("#sheet-add")) {
        const product = state.product;
        if (product) {
          addProduct(product.id, state.qty);
          closeSheet();
        }
        return;
      }

      if (event.target.closest("[data-close-sheet]")) {
        closeSheet();
        return;
      }

      if (event.target.closest("#search-toggle")) {
        const wrap = $("#search-wrap");
        wrap.hidden = !wrap.hidden;
        if (!wrap.hidden) $("#search-input").focus();
        return;
      }

      if (event.target.closest("#search-clear")) {
        $("#search-input").value = "";
        state.query = "";
        renderGrid();
        return;
      }

      if (event.target.closest("#cart-clear")) {
        clearCart();
        return;
      }

      if (event.target.closest("#cart-checkout")) {
        openCheckout();
        return;
      }

      if (event.target.closest("#checkout-next")) {
        onMainButton();
        return;
      }

      if (event.target.closest("#checkout-close")) {
        if (state.checkoutStep === 2) {
          state.checkoutStep = 1;
          renderCheckout();
        } else {
          closeCheckout();
        }
        return;
      }

      if (event.target.closest("#success-orders")) {
        hideSuccess();
        setTab("orders");
        loadOrders(true);
        return;
      }

      if (event.target.closest("#success-close")) {
        hideSuccess();
        setTab("menu");
        return;
      }

      if (event.target.closest("#about-chat") && state.shop.support) {
        const handle = state.shop.support.replace(/^@/, "");
        if (tg?.openTelegramLink) tg.openTelegramLink(`https://t.me/${handle}`);
        else window.open(`https://t.me/${handle}`, "_blank");
      }
    });

    $("#search-input")?.addEventListener("input", (event) => {
      state.query = event.target.value;
      renderGrid();
    });

    // простая маска телефона прямо в поле
    document.addEventListener("input", (event) => {
      if (event.target.id !== "inp-phone") return;
      let digits = event.target.value.replace(/\D/g, "").slice(0, 11);
      if (digits.length === 10) digits = "7" + digits;
      let formatted = digits;
      if (digits.length > 0) {
        const parts = [digits.slice(0, 1)];
        if (digits.length > 1) parts.push(digits.slice(1, 4));
        if (digits.length > 4) parts.push(digits.slice(4, 7));
        if (digits.length > 7) parts.push(digits.slice(7, 9));
        if (digits.length > 9) parts.push(digits.slice(9, 11));
        formatted = parts[0] === "7" || parts[0] === "8"
          ? `+7 ${parts.slice(1).join(" ")}`
          : `+${parts.join(" ")}`;
      }
      event.target.value = formatted;
      state.checkoutData.phone = formatted;
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!$("#sheet").hidden) closeSheet();
        else if (!$("#checkout").hidden) closeCheckout();
      }
    });
  }

  /* -------------------------------------------------- старт */
  async function boot() {
    initTelegram();
    applyTheme();
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);
    document.body.dataset.activeTab = "menu";
    bindEvents();
    renderSkeletons();
    if (tg?.MainButton) tg.MainButton.hide();

    try {
      let data = null;
      try {
        data = await api("/api/bootstrap");
        state.mode = "api";
      } catch (apiError) {
        // страница открыта как статика (GitHub Pages): берём каталог из data.json
        if (apiError.status && apiError.status !== 401 && apiError.status !== 404) throw apiError;
        await loadStaticBootstrap();
      }
      if (data) {
        state.shop = data.shop;
        state.categories = data.categories;
        state.products = data.products;
        state.cart = data.cart;
      }

      renderAbout();
      renderChips();
      renderGrid();
      renderCart();
      updateBadge();
      if (tg?.BackButton) tg.BackButton.hide();

      const initial = (location.hash || "").replace("#", "");
      if (["menu", "cart", "orders", "about"].includes(initial)) setTab(initial, false);
      if (initial === "orders") loadOrders(true);
    } catch (error) {
      $("#grid").innerHTML = "";
      $("#empty-menu").hidden = false;
      $("#empty-menu .empty__title").textContent =
        error.status === 401 ? "Откройте магазин из Telegram" : "Магазин не отвечает";
      $("#empty-menu .empty__text").textContent =
        error.status === 401
          ? "Мини-приложение работает внутри бота: нажмите «Магазин» в чате"
          : "Проверьте, что сервер запущен, и обновите страницу";
    }
  }

  window.addEventListener("hashchange", () => {
    const target = (location.hash || "").replace("#", "");
    if (["menu", "cart", "orders", "about"].includes(target)) {
      setTab(target, false);
      if (target === "orders") {
        state.ordersLoaded = false;
        loadOrders(true);
      }
    }
  });

  document.addEventListener("DOMContentLoaded", boot);
})();
