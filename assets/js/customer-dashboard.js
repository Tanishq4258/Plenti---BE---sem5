/**
 * PLENTI — CUSTOMER DASHBOARD
 * Exclusive portal for 'customer' role with live food discovery, cart,
 * Razorpay payment checkout & signature verification, order tracking, notifications, and profile.
 */

const custState = {
  user: null,
  listings: [],
  orders: [],
  notifications: [],
  cart: [],
  category: "all",
  search: "",
  sort: "newest",
  nearbyOnly: false,
  orderFilter: "all",
  activeModalItem: null,
  modalQty: 1
};

let custPollTimer = null;

function getCartKey() {
  return `plenti_cart_${custState.user?.id || custState.user?._id || "guest"}`;
}

function loadCart() {
  try {
    custState.cart = JSON.parse(localStorage.getItem(getCartKey()) || "[]");
  } catch {
    custState.cart = [];
  }
  updateCartBadges();
}

function saveCart() {
  localStorage.setItem(getCartKey(), JSON.stringify(custState.cart));
  updateCartBadges();
  renderCart();
}

function updateCartBadges() {
  const count = custState.cart.reduce((s, i) => s + (i.quantity || 1), 0);
  setElText("custCartBadge", count);
  setElText("custTopCartCount", count);
  setElText("cartPanelCount", `${count} item${count === 1 ? "" : "s"}`);
}

document.addEventListener("DOMContentLoaded", async () => {
  const authResult = await PlentiGuards.enforceRole("customer");
  if (!authResult) return;

  custState.user = authResult.user;
  populateUserChrome();
  loadCart();

  initCustomerNavigation();
  initCustomerSidebarToggle();
  initDiscoverFilters();
  initCartPaymentToggle();
  initProfileForms();

  document.getElementById("custLogoutBtn")?.addEventListener("click", PlentiGuards.logoutAndRedirect);

  await fetchAllCustomerData();

  // Check if redirected from public index.html with ?buy=<listingId> or ?cart=1
  const params = new URLSearchParams(window.location.search);
  const buyId = params.get("buy");
  if (buyId) {
    switchCustomerTab("discover");
    openCustItemModal(buyId);
  } else if (params.get("cart") === "1") {
    switchCustomerTab("cart");
  }

  custPollTimer = setInterval(fetchAllCustomerData, 10000);
});

window.addEventListener("beforeunload", () => {
  if (custPollTimer) clearInterval(custPollTimer);
});

function populateUserChrome() {
  const u = custState.user;
  if (!u) return;
  const initials = (u.name || "CU")
    .split(" ")
    .map(p => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  setElText("custAvatar", initials);
  setElText("custSidebarName", u.name || "Plenti Member");
  setElText("custSidebarCity", u.city || "Chandigarh");
  setElText("custNearbyCityLabel", u.city || "Chandigarh");

  setInputVal("custProfName", u.name || "");
  setInputVal("custProfEmail", u.email || "");
  setInputVal("custProfPhone", u.phone || "");
  setInputVal("custProfCity", u.city || "Chandigarh");
  setInputVal("custProfAddress", u.address || "");
}

// ==================== LIVE DATA FETCH ====================
async function fetchAllCustomerData() {
  try {
    const [listRes, ordRes, notifRes] = await Promise.all([
      PlentiAPI.listings.getAll().catch(() => null),
      PlentiAPI.orders.getMyOrders().catch(() => null),
      PlentiAPI.notifications.getAll().catch(() => null)
    ]);

    if (listRes && Array.isArray(listRes.data)) {
      custState.listings = listRes.data.map(l => ({
        id: l._id,
        title: l.title,
        description: l.description || "Fresh surplus food prepared today.",
        category: l.category || "Meals",
        originalPrice: l.originalPrice,
        discountedPrice: l.discountedPrice,
        discountPercent: l.discountPercentage || Math.round(((l.originalPrice - l.discountedPrice) / (l.originalPrice || 1)) * 100),
        quantity: l.quantity,
        pickupStart: l.pickupStart || "18:00",
        pickupEnd: l.pickupEnd || "21:30",
        instructions: l.instructions || "Show your 4-digit pickup code at the counter.",
        image: l.image || "https://images.unsplash.com/photo-1509440159596-0249088772ff?w=600&q=80",
        businessId: l.business?._id || "",
        store: l.business?.businessName || "Local Partner",
        address: l.business?.address || "Chandigarh",
        city: l.business?.city || "Chandigarh",
        operatingHours: l.business?.operatingHours || "09:00 AM - 10:00 PM"
      }));
    }

    if (ordRes && Array.isArray(ordRes.data)) {
      custState.orders = ordRes.data;
    }

    if (notifRes && Array.isArray(notifRes.data)) {
      custState.notifications = notifRes.data;
      const unread = notifRes.unreadCount || 0;
      const badge = document.getElementById("custNotifBadge");
      if (badge) {
        badge.textContent = unread;
        badge.style.display = unread > 0 ? "inline-block" : "none";
      }
      setElText("custNotifCountLabel", `${unread} unread`);
    }

    renderCustomerOverview();
    renderDiscoverListings();
    renderCart();
    renderCustomerOrders();
    renderCustomerHistory();
    renderNotifications();
  } catch (err) {
    console.warn("[Customer Dashboard] Sync note:", err.message);
  }
}

// ==================== NAVIGATION ====================
function initCustomerNavigation() {
  document.querySelectorAll(".dash-nav-item[data-tab]").forEach(item => {
    item.addEventListener("click", e => {
      e.preventDefault();
      switchCustomerTab(item.getAttribute("data-tab"));
    });
  });

  const hash = window.location.hash.replace("#", "");
  if (hash && document.getElementById(`sec-${hash}`)) {
    switchCustomerTab(hash);
  }
}

window.switchCustomerTab = function (tabId) {
  document.querySelectorAll(".dash-nav-item[data-tab]").forEach(el => {
    el.classList.toggle("active", el.getAttribute("data-tab") === tabId);
  });
  document.querySelectorAll(".dash-section").forEach(sec => sec.classList.remove("active"));
  const target = document.getElementById(`sec-${tabId}`);
  if (target) target.classList.add("active");

  const titles = {
    overview: "Customer Home",
    discover: "Browse Surplus Food",
    cart: "Shopping Cart & Checkout",
    orders: "My Orders & Tracking",
    history: "Order History",
    notifications: "Notifications",
    profile: "Profile & Account Settings"
  };
  setElText("custPageTitle", titles[tabId] || "Customer Portal");
  window.location.hash = tabId;
  closeMobileSidebar();
};

// ==================== OVERVIEW ====================
function renderCustomerOverview() {
  const nonCancelled = custState.orders.filter(o => o.orderStatus !== "cancelled");
  const activeOrders = custState.orders.filter(o => ["pending", "confirmed", "preparing", "ready"].includes(o.orderStatus));
  const mealsRescued = nonCancelled.reduce(
    (sum, o) => sum + (o.items || []).reduce((s, i) => s + (i.quantity || 1), 0),
    0
  );
  const totalSpent = nonCancelled.reduce((sum, o) => sum + (o.totalAmount || 0), 0);

  setElText("custStatMeals", mealsRescued);
  setElText("custStatSaved", `₹${totalSpent.toLocaleString()}`);
  setElText("custStatActive", activeOrders.length);
  setElText("custStatKg", `${(mealsRescued * 1.5).toFixed(1)} kg`);
  setElText("custActiveOrdersBadge", activeOrders.length);
  setElText("custActiveTrackerCount", `${activeOrders.length} active`);

  // Active tracker body
  const trackerBody = document.getElementById("custActiveTrackerBody");
  if (trackerBody) {
    if (activeOrders.length === 0) {
      trackerBody.innerHTML = `<p style="color:var(--dash-text-muted); font-size:0.9rem;">No active pickup orders right now. Browse fresh surplus deals below!</p>`;
    } else {
      trackerBody.innerHTML = activeOrders.slice(0, 2).map(o => renderOrderCardHtml(o)).join("");
    }
  }

  // Nearby deals (up to 3 matching user city or latest)
  const nearbyGrid = document.getElementById("custNearbyDealsGrid");
  if (nearbyGrid) {
    const userCity = (custState.user?.city || "").toLowerCase();
    let deals = custState.listings.filter(l => !userCity || (l.city || "").toLowerCase().includes(userCity));
    if (deals.length === 0) deals = custState.listings;
    if (deals.length === 0) {
      nearbyGrid.innerHTML = `<p style="color:var(--dash-text-muted); grid-column:1/-1;">No active surplus boxes right now. Check back soon as local bakeries and cafes publish surplus food!</p>`;
    } else {
      nearbyGrid.innerHTML = deals.slice(0, 3).map(renderFoodCardHtml).join("");
    }
  }
}

// ==================== DISCOVER & FILTERS ====================
function initDiscoverFilters() {
  document.getElementById("custSearchInput")?.addEventListener("input", e => {
    custState.search = e.target.value.toLowerCase().trim();
    renderDiscoverListings();
  });

  document.getElementById("custSortSelect")?.addEventListener("change", e => {
    custState.sort = e.target.value;
    renderDiscoverListings();
  });

  document.getElementById("custNearbyOnlyToggle")?.addEventListener("change", e => {
    custState.nearbyOnly = e.target.checked;
    renderDiscoverListings();
  });

  document.getElementById("custCategoryBar")?.addEventListener("click", e => {
    const pill = e.target.closest(".cust-cat-pill");
    if (!pill) return;
    document.querySelectorAll(".cust-cat-pill").forEach(p => p.classList.remove("active"));
    pill.classList.add("active");
    custState.category = pill.getAttribute("data-category") || "all";
    renderDiscoverListings();
  });
}

function renderDiscoverListings() {
  const grid = document.getElementById("custDiscoverGrid");
  if (!grid) return;

  const userCity = (custState.user?.city || "").toLowerCase();
  let filtered = custState.listings.filter(item => {
    const catOk = custState.category === "all" || item.category.toLowerCase() === custState.category.toLowerCase();
    const searchOk =
      !custState.search ||
      item.title.toLowerCase().includes(custState.search) ||
      item.store.toLowerCase().includes(custState.search) ||
      item.address.toLowerCase().includes(custState.search) ||
      item.category.toLowerCase().includes(custState.search);
    const nearbyOk = !custState.nearbyOnly || !userCity || item.city.toLowerCase().includes(userCity);
    return catOk && searchOk && nearbyOk;
  });

  if (custState.sort === "discount") {
    filtered.sort((a, b) => b.discountPercent - a.discountPercent);
  } else if (custState.sort === "price_low") {
    filtered.sort((a, b) => a.discountedPrice - b.discountedPrice);
  } else if (custState.sort === "price_high") {
    filtered.sort((a, b) => b.discountedPrice - a.discountedPrice);
  }

  setElText("custListingsCountBadge", `${filtered.length} available`);

  if (filtered.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:40px; color:var(--dash-text-muted);">No matching surplus food boxes found. Try clearing filters!</div>`;
    return;
  }

  grid.innerHTML = filtered.map(renderFoodCardHtml).join("");
}

function renderFoodCardHtml(item) {
  const esc = PlentiGuards.escapeHtml;
  return `
    <article class="dash-food-card">
      <div class="dash-food-img-wrap">
        <img src="${esc(item.image)}" alt="${esc(item.title)}" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=700&q=80'" />
        <span class="dash-food-discount">${item.discountPercent}% OFF</span>
        <span class="dash-food-badge">⏰ ${esc(item.pickupStart)} – ${esc(item.pickupEnd)}</span>
      </div>
      <div class="dash-food-body">
        <div style="font-size:0.76rem; color:var(--dash-text-muted); font-weight:700;">
          📍 ${esc(item.store)} · ${esc(item.category)}
        </div>
        <h4 style="font-size:1rem; font-weight:800; color:var(--dash-text); line-height:1.3;">${esc(item.title)}</h4>
        <p style="font-size:0.82rem; color:var(--dash-text-muted); line-height:1.4; flex:1;">${esc(item.description.slice(0, 85))}${item.description.length > 85 ? "..." : ""}</p>
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; color:var(--dash-text-muted);">
          <span>${esc(item.address)}</span>
          <strong style="color:var(--dash-primary-dark);">${item.quantity} left</strong>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; padding-top:10px; border-top:1px solid var(--dash-border); gap:8px;">
          <div>
            <span style="font-size:1.15rem; font-weight:850; color:var(--dash-primary-dark);">₹${item.discountedPrice}</span>
            <span style="font-size:0.78rem; color:var(--dash-text-subtle); text-decoration:line-through; margin-left:4px;">₹${item.originalPrice}</span>
          </div>
          <div style="display:flex; gap:6px;">
            <button type="button" class="btn btn-outline btn-sm" onclick="addToCart('${item.id}', 1)">+ Cart</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="openCustItemModal('${item.id}')">Details</button>
          </div>
        </div>
      </div>
    </article>
  `;
}

// ==================== ITEM DETAILS MODAL ====================
window.openCustItemModal = function (listingId) {
  const item = custState.listings.find(x => x.id === listingId);
  if (!item) return;

  custState.activeModalItem = item;
  custState.modalQty = 1;
  const esc = PlentiGuards.escapeHtml;

  document.getElementById("custItemModalTitle").textContent = item.title;
  document.getElementById("custItemModalBody").innerHTML = `
    <img src="${esc(item.image)}" alt="${esc(item.title)}" style="width:100%; height:190px; object-fit:cover; border-radius:12px; margin-bottom:14px;" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=700&q=80'" />
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:10px;">
      <div>
        <div style="font-size:0.84rem; color:var(--dash-text-muted); font-weight:700;">📍 ${esc(item.store)} · ${esc(item.address)}</div>
        <div style="font-size:0.78rem; color:var(--dash-text-subtle);">Hours: ${esc(item.operatingHours)}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:1.35rem; font-weight:850; color:var(--dash-primary);">₹${item.discountedPrice}</div>
        <div style="font-size:0.8rem; color:var(--dash-text-subtle); text-decoration:line-through;">₹${item.originalPrice} (${item.discountPercent}% OFF)</div>
      </div>
    </div>
    <p style="font-size:0.88rem; color:var(--dash-text); line-height:1.5; margin-bottom:14px;">${esc(item.description)}</p>
    <div style="background:#F8FAFC; border:1px solid var(--dash-border); border-radius:10px; padding:12px 14px; font-size:0.84rem; display:grid; gap:6px; margin-bottom:14px;">
      <div>⏰ <strong>Pickup Window:</strong> ${esc(item.pickupStart)} – ${esc(item.pickupEnd)}</div>
      <div>📦 <strong>Available Portions:</strong> ${item.quantity} left</div>
      <div>📝 <strong>Pickup Note:</strong> ${esc(item.instructions)}</div>
    </div>
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <span style="font-weight:750; font-size:0.9rem;">Quantity:</span>
      <div style="display:flex; align-items:center; gap:10px;">
        <button type="button" class="btn btn-outline btn-sm" onclick="changeModalQty(-1)">−</button>
        <strong id="custModalQtyVal" style="min-width:20px; text-align:center;">1</strong>
        <button type="button" class="btn btn-outline btn-sm" onclick="changeModalQty(1)">+</button>
      </div>
    </div>
  `;

  document.getElementById("custItemModalFooter").innerHTML = `
    <button type="button" class="btn btn-outline" onclick="addToCart('${item.id}', custState.modalQty); closeCustItemModal();">Add to Cart</button>
    <button type="button" class="btn btn-primary" onclick="quickCheckoutItem('${item.id}', custState.modalQty)">Buy &amp; Pay Now →</button>
  `;

  document.getElementById("custItemModal").classList.add("open");
};

window.changeModalQty = function (delta) {
  if (!custState.activeModalItem) return;
  const next = custState.modalQty + delta;
  if (next < 1) return;
  if (next > custState.activeModalItem.quantity) {
    PlentiGuards.notify("Stock Limit", `Only ${custState.activeModalItem.quantity} portion(s) left.`, "warning");
    return;
  }
  custState.modalQty = next;
  setElText("custModalQtyVal", next);
};

window.closeCustItemModal = function () {
  document.getElementById("custItemModal")?.classList.remove("open");
};

window.quickCheckoutItem = function (listingId, qty) {
  addToCart(listingId, qty, true);
  closeCustItemModal();
  switchCustomerTab("cart");
};

// ==================== CART MANAGEMENT ====================
window.addToCart = function (listingId, qty = 1, silent = false) {
  const item = custState.listings.find(x => x.id === listingId);
  if (!item) return;

  const existing = custState.cart.find(c => c.listingId === listingId);
  const desiredQty = (existing ? existing.quantity : 0) + qty;
  if (desiredQty > item.quantity) {
    PlentiGuards.notify("Stock Limit", `Only ${item.quantity} portion(s) available for ${item.title}.`, "warning");
    return;
  }

  if (existing) {
    existing.quantity = desiredQty;
  } else {
    custState.cart.push({
      listingId: item.id,
      title: item.title,
      store: item.store,
      image: item.image,
      originalPrice: item.originalPrice,
      discountedPrice: item.discountedPrice,
      pickupWindow: `${item.pickupStart} – ${item.pickupEnd}`,
      maxStock: item.quantity,
      quantity: qty
    });
  }

  saveCart();
  if (!silent) {
    PlentiGuards.notify("Added to Cart", `${qty}x ${item.title} added to your cart.`, "success");
  }
};

window.updateCartItemQty = function (listingId, delta) {
  const entry = custState.cart.find(c => c.listingId === listingId);
  if (!entry) return;
  const live = custState.listings.find(x => x.id === listingId);
  const maxStock = live ? live.quantity : entry.maxStock;
  const next = entry.quantity + delta;
  if (next <= 0) {
    custState.cart = custState.cart.filter(c => c.listingId !== listingId);
  } else if (next > maxStock) {
    PlentiGuards.notify("Stock Limit", `Only ${maxStock} left in stock.`, "warning");
    return;
  } else {
    entry.quantity = next;
  }
  saveCart();
};

window.removeFromCart = function (listingId) {
  custState.cart = custState.cart.filter(c => c.listingId !== listingId);
  saveCart();
};

window.clearCart = function () {
  custState.cart = [];
  saveCart();
};

function initCartPaymentToggle() {
  document.querySelectorAll('input[name="cartPayMethod"]').forEach(radio => {
    radio.addEventListener("change", () => {
      const rzpLbl = document.getElementById("cartPayRazorpayLabel");
      const cashLbl = document.getElementById("cartPayCashLabel");
      if (rzpLbl && cashLbl) {
        rzpLbl.style.borderColor = radio.value === "RAZORPAY" ? "var(--dash-primary)" : "var(--dash-border)";
        rzpLbl.style.background = radio.value === "RAZORPAY" ? "var(--dash-primary-light)" : "#FFFFFF";
        cashLbl.style.borderColor = radio.value === "CASH_ON_PICKUP" ? "var(--dash-primary)" : "var(--dash-border)";
        cashLbl.style.background = radio.value === "CASH_ON_PICKUP" ? "var(--dash-primary-light)" : "#FFFFFF";
      }
    });
  });
}

function renderCart() {
  const container = document.getElementById("custCartItemsContainer");
  if (!container) return;

  const esc = PlentiGuards.escapeHtml;
  let origTotal = 0;
  let payTotal = 0;

  if (custState.cart.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:32px 12px;">
        <div style="font-size:2.4rem; margin-bottom:8px;">🛒</div>
        <h4 style="font-weight:800; margin-bottom:6px;">Your cart is empty</h4>
        <p style="color:var(--dash-text-muted); font-size:0.86rem; margin-bottom:16px;">Add surplus food boxes to rescue delicious meals and save money.</p>
        <button type="button" class="btn btn-primary btn-sm" onclick="switchCustomerTab('discover')">Browse Surplus Food →</button>
      </div>
    `;
  } else {
    container.innerHTML = custState.cart.map(c => {
      origTotal += (c.originalPrice || c.discountedPrice) * c.quantity;
      payTotal += c.discountedPrice * c.quantity;
      return `
        <div style="display:flex; align-items:center; gap:14px; padding:14px 0; border-bottom:1px solid var(--dash-border); flex-wrap:wrap;">
          <img src="${esc(c.image)}" alt="${esc(c.title)}" style="width:64px; height:64px; border-radius:10px; object-fit:cover;" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=400&q=80'" />
          <div style="flex:1; min-width:160px;">
            <div style="font-weight:800; color:var(--dash-text); font-size:0.95rem;">${esc(c.title)}</div>
            <div style="font-size:0.78rem; color:var(--dash-text-muted);">📍 ${esc(c.store)} · ⏰ ${esc(c.pickupWindow)}</div>
            <div style="font-size:0.85rem; font-weight:800; color:var(--dash-primary-dark); margin-top:2px;">₹${c.discountedPrice} <span style="text-decoration:line-through; color:var(--dash-text-subtle); font-weight:500;">₹${c.originalPrice}</span></div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <button type="button" class="btn btn-outline btn-sm" onclick="updateCartItemQty('${c.listingId}', -1)">−</button>
            <strong style="min-width:20px; text-align:center;">${c.quantity}</strong>
            <button type="button" class="btn btn-outline btn-sm" onclick="updateCartItemQty('${c.listingId}', 1)">+</button>
          </div>
          <div style="text-align:right; min-width:80px;">
            <div style="font-weight:850;">₹${(c.discountedPrice * c.quantity).toFixed(2)}</div>
            <button type="button" style="font-size:0.75rem; color:#EF4444; cursor:pointer; font-weight:700;" onclick="removeFromCart('${c.listingId}')">Remove</button>
          </div>
        </div>
      `;
    }).join("");
  }

  setElText("cartOrigTotal", `₹${origTotal.toFixed(2)}`);
  setElText("cartSavingsTotal", `₹${Math.max(0, origTotal - payTotal).toFixed(2)}`);
  setElText("cartPayableTotal", `₹${payTotal.toFixed(2)}`);
}

// ==================== CHECKOUT & RAZORPAY FLOW ====================
window.handleCartCheckout = async function () {
  const errEl = document.getElementById("cartCheckoutError");
  const btn = document.getElementById("cartCheckoutBtn");
  if (errEl) errEl.style.display = "none";

  if (custState.cart.length === 0) {
    if (errEl) {
      errEl.textContent = "Your cart is empty. Add at least one surplus box to checkout.";
      errEl.style.display = "block";
    }
    return;
  }

  const payMethod = document.querySelector('input[name="cartPayMethod"]:checked')?.value || "RAZORPAY";
  const notes = document.getElementById("cartOrderNotes")?.value.trim() || "";
  const itemsPayload = custState.cart.map(c => ({ listingId: c.listingId, quantity: c.quantity }));

  btn.disabled = true;
  btn.textContent = "Processing Checkout...";

  if (payMethod === "CASH_ON_PICKUP") {
    try {
      const res = await PlentiAPI.orders.create({ items: itemsPayload, notes: notes || "Cash on pickup" });
      clearCart();
      await fetchAllCustomerData();
      showOrderSuccessModal(res.orders || [res.data], false);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "Checkout failed.";
        errEl.style.display = "block";
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Proceed to Checkout ✓";
    }
    return;
  }

  // Official Razorpay Flow
  try {
    btn.textContent = "Creating Razorpay Order...";
    const orderRes = await PlentiAPI.payments.createOrder({
      items: itemsPayload,
      notes: notes || "Online checkout via Customer Dashboard"
    });
    const orderData = orderRes.data;

    if (typeof window.Razorpay === "undefined") {
      throw new Error("Razorpay Checkout SDK is unavailable. Check your internet connection.");
    }

    openRazorpayCheckoutModal(orderData, () => {
      clearCart();
    });
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Unable to initiate Razorpay payment.";
      errEl.style.display = "block";
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Proceed to Checkout ✓";
  }
};

function openRazorpayCheckoutModal(orderData, onSuccessClear) {
  const options = {
    key: orderData.keyId,
    amount: orderData.amountPaise,
    currency: orderData.currency || "INR",
    name: "Plenti — Save More. Waste Less.",
    description: `Surplus Order ${orderData.orderNumber}`,
    order_id: orderData.razorpayOrderId,
    prefill: {
      name: orderData.customer?.name || "",
      email: orderData.customer?.email || "",
      contact: orderData.customer?.phone || ""
    },
    theme: { color: "#10B981" },
    modal: {
      ondismiss: async function () {
        await PlentiAPI.payments
          .reportFailure({
            razorpay_order_id: orderData.razorpayOrderId,
            error_code: "USER_CANCELLED",
            error_description: "Checkout modal closed by customer before payment completion"
          })
          .catch(() => {});
        if (onSuccessClear) onSuccessClear();
        await fetchAllCustomerData();
        PlentiGuards.notify(
          "Payment Incomplete",
          "Your order is saved as Pending Payment. You can complete payment anytime under My Orders.",
          "warning"
        );
        switchCustomerTab("orders");
      }
    },
    handler: async function (paymentResp) {
      showVerifyingPaymentModal();
      try {
        const verifyRes = await PlentiAPI.payments.verify({
          razorpay_order_id: paymentResp.razorpay_order_id,
          razorpay_payment_id: paymentResp.razorpay_payment_id,
          razorpay_signature: paymentResp.razorpay_signature
        });
        if (onSuccessClear) onSuccessClear();
        await fetchAllCustomerData();
        showOrderSuccessModal(verifyRes.data?.orders || [], true, paymentResp.razorpay_payment_id);
      } catch (err) {
        showPaymentErrorModal(err.message || "Signature verification failed.", orderData.primaryOrderId);
        await fetchAllCustomerData();
      }
    }
  };

  const rzp = new window.Razorpay(options);
  rzp.on("payment.failed", async function (resp) {
    const desc = resp.error?.description || "Payment declined by gateway.";
    await PlentiAPI.payments
      .reportFailure({
        razorpay_order_id: orderData.razorpayOrderId,
        error_code: resp.error?.code || "PAYMENT_FAILED",
        error_description: desc
      })
      .catch(() => {});
    if (onSuccessClear) onSuccessClear();
    await fetchAllCustomerData();
    showPaymentErrorModal(desc, orderData.primaryOrderId);
  });

  rzp.open();
}

function showVerifyingPaymentModal() {
  document.getElementById("custResultModalTitle").textContent = "Verifying Payment";
  document.getElementById("custResultModalBody").innerHTML = `
    <div style="text-align:center; padding:32px 10px;">
      <div style="font-size:2.4rem; margin-bottom:12px;">⏳</div>
      <h4 style="font-weight:800; font-size:1.15rem; margin-bottom:6px;">Verifying Razorpay Signature...</h4>
      <p style="color:var(--dash-text-muted); font-size:0.88rem;">Please wait while our server verifies your payment securely.</p>
    </div>
  `;
  document.getElementById("custResultModalFooter").innerHTML = "";
  document.getElementById("custOrderResultModal").classList.add("open");
}

function showOrderSuccessModal(orders, isPaidOnline, rzpPaymentId = "") {
  const esc = PlentiGuards.escapeHtml;
  document.getElementById("custResultModalTitle").textContent = isPaidOnline
    ? "Payment Verified & Order Confirmed!"
    : "Reservation Confirmed!";

  const cards = (orders || []).map(o => `
    <div style="background:#F8FAFC; border:2px dashed var(--dash-primary); border-radius:12px; padding:14px; margin-bottom:12px; text-align:left;">
      <div style="display:flex; justify-content:space-between; margin-bottom:6px;">
        <strong>Order ${esc(o.orderId)}</strong>
        <span class="badge ${isPaidOnline ? "badge-paid" : "badge-pending"}">${isPaidOnline ? "PAID ✓" : "CASH ON PICKUP"}</span>
      </div>
      <div style="font-size:0.84rem; color:var(--dash-text-muted); margin-bottom:6px;">
        ${(o.items || []).map(i => `${i.quantity}x ${esc(i.title)}`).join(", ")}
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; border-top:1px solid var(--dash-border); padding-top:8px;">
        <span style="font-size:0.82rem; color:var(--dash-text-muted);">⏰ ${esc(o.pickupWindow)}</span>
        <span style="font-family:monospace; font-size:1.25rem; font-weight:850; color:var(--dash-primary-dark);">PIN: ${esc(o.pickupCode)}</span>
      </div>
    </div>
  `).join("");

  document.getElementById("custResultModalBody").innerHTML = `
    <div style="text-align:center;">
      <div style="font-size:3rem; margin-bottom:8px;">🎉</div>
      <h4 style="font-size:1.25rem; font-weight:850; color:var(--dash-primary-dark); margin-bottom:4px;">Surplus Rescued!</h4>
      <p style="font-size:0.88rem; color:var(--dash-text-muted); margin-bottom:16px;">
        ${rzpPaymentId ? `Razorpay Ref: <code>${esc(rzpPaymentId)}</code>` : "Show your 4-digit PIN at the pickup counter."}
      </p>
      ${cards}
    </div>
  `;

  document.getElementById("custResultModalFooter").innerHTML = `
    <button type="button" class="btn btn-primary" style="width:100%;" onclick="closeCustResultModal(); switchCustomerTab('orders');">
      Track My Orders →
    </button>
  `;

  document.getElementById("custOrderResultModal").classList.add("open");
  PlentiGuards.notify("Order Confirmed!", "Your surplus meal reservation is ready to track.", "success");
}

function showPaymentErrorModal(message, retryOrderId) {
  const esc = PlentiGuards.escapeHtml;
  document.getElementById("custResultModalTitle").textContent = "Payment Not Completed";
  document.getElementById("custResultModalBody").innerHTML = `
    <div style="text-align:center; padding:16px 8px;">
      <div style="font-size:2.8rem; margin-bottom:10px;">⚠️</div>
      <h4 style="font-weight:800; color:#991B1B; margin-bottom:8px;">Payment Failed</h4>
      <p style="font-size:0.88rem; color:var(--dash-text-muted);">${esc(message)}</p>
    </div>
  `;
  document.getElementById("custResultModalFooter").innerHTML = `
    <button type="button" class="btn btn-outline" onclick="closeCustResultModal(); switchCustomerTab('orders');">View Orders</button>
    ${retryOrderId ? `<button type="button" class="btn btn-primary" onclick="closeCustResultModal(); retryCustomerPayment('${retryOrderId}');">Retry Payment</button>` : ""}
  `;
  document.getElementById("custOrderResultModal").classList.add("open");
}

window.closeCustResultModal = function () {
  document.getElementById("custOrderResultModal")?.classList.remove("open");
};

window.retryCustomerPayment = async function (orderId) {
  try {
    const res = await PlentiAPI.payments.retry(orderId);
    openRazorpayCheckoutModal(res.data);
  } catch (err) {
    PlentiGuards.notify("Retry Error", err.message, "error");
  }
};

window.cancelCustomerOrder = async function (orderId) {
  if (!confirm("Cancel this reservation and release the portions back to the store?")) return;
  try {
    await PlentiAPI.orders.cancel(orderId, "Cancelled by customer");
    PlentiGuards.notify("Order Cancelled", "Reservation cancelled and stock restored.", "info");
    await fetchAllCustomerData();
  } catch (err) {
    alert(err.message);
  }
};

// ==================== ORDERS & HISTORY RENDERING ====================
window.setCustOrderFilter = function (val) {
  custState.orderFilter = val;
  document.querySelectorAll("#sec-orders .order-filter-tab").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-filter") === val);
  });
  renderCustomerOrders();
};

function renderOrderCardHtml(o) {
  const esc = PlentiGuards.escapeHtml;
  const steps = ["pending", "confirmed", "preparing", "ready", "completed"];
  const curIdx = steps.indexOf(o.orderStatus);
  const canPayRetry = (o.paymentStatus === "pending" || o.paymentStatus === "failed") && o.paymentMethod !== "Cash on Pickup" && o.orderStatus !== "cancelled";
  const canCancel = ["pending", "confirmed"].includes(o.orderStatus) && o.paymentStatus !== "paid";

  const stepperHtml = o.orderStatus === "cancelled"
    ? `<span class="badge badge-cancelled">Cancelled</span>`
    : `<div class="order-stepper">
        ${steps.map((st, idx) => {
          const cls = idx < curIdx ? "done" : idx === curIdx ? "current" : "";
          const label = st === "preparing" ? "In Prep" : st === "ready" ? "Ready" : st.charAt(0).toUpperCase() + st.slice(1);
          return `<span class="step-pill ${cls}">${label}</span>`;
        }).join(" → ")}
      </div>`;

  return `
    <div style="border:1px solid var(--dash-border); border-radius:14px; padding:18px; margin-bottom:14px; background:#FFFFFF;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px; flex-wrap:wrap;">
            <strong style="font-size:1rem;">${esc(o.orderId)}</strong>
            <span class="badge badge-${o.orderStatus}">${esc(o.orderStatus)}</span>
            <span class="badge badge-${o.paymentStatus}">${esc(o.paymentStatus.toUpperCase())}</span>
          </div>
          <div style="font-weight:750; color:var(--dash-text);">🏪 ${esc(o.business?.businessName || "Partner Store")}</div>
          <div style="font-size:0.82rem; color:var(--dash-text-muted); margin-top:2px;">
            📍 ${esc(o.business?.address || "Chandigarh")} · ⏰ ${esc(o.pickupWindow)}
          </div>
          <div style="font-size:0.85rem; margin-top:6px;">
            <strong>Items:</strong> ${(o.items || []).map(i => `${i.quantity}x ${esc(i.title)}`).join(", ")}
          </div>
          <div style="font-size:0.78rem; color:var(--dash-text-muted); margin-top:4px;">
            🗓️ Ordered: ${o.createdAt ? new Date(o.createdAt).toLocaleString("en-IN") : "Recently"} · 💳 ${esc(o.paymentMethod || (o.razorpayPaymentId ? "Razorpay" : "Online / Pickup"))}
          </div>
          ${o.razorpayPaymentId ? `<div style="font-size:0.76rem; color:var(--dash-text-muted); margin-top:4px;">Ref: <code>${esc(o.razorpayPaymentId)}</code></div>` : ""}
          ${stepperHtml}
        </div>
        <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:8px;">
          <div style="font-size:1.25rem; font-weight:850; color:var(--dash-primary-dark);">₹${o.totalAmount}</div>
          <div style="background:var(--dash-primary-light); border:1px dashed var(--dash-primary); color:var(--dash-primary-dark); padding:4px 12px; border-radius:8px; font-family:monospace; font-weight:850; font-size:0.95rem;">
            PIN: ${esc(o.pickupCode)}
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
            ${canPayRetry ? `<button type="button" class="btn btn-primary btn-sm" onclick="retryCustomerPayment('${o._id}')">⚡ Pay Now</button>` : ""}
            ${canCancel ? `<button type="button" class="btn btn-danger btn-sm" onclick="cancelCustomerOrder('${o._id}')">Cancel</button>` : ""}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderCustomerOrders() {
  const container = document.getElementById("custOrdersList");
  if (!container) return;

  if (custState.orderFilter === "all") {
    const currentStatuses = new Set(["pending", "confirmed", "preparing", "ready"]);
    const currentOrders = custState.orders.filter(o => currentStatuses.has(o.orderStatus));
    const previousOrders = custState.orders.filter(o => !currentStatuses.has(o.orderStatus));
    setElText("custOrdersCountBadge", `${custState.orders.length} order${custState.orders.length === 1 ? "" : "s"}`);

    if (custState.orders.length === 0) {
      container.innerHTML = `
        <div style="text-align:center; padding:36px; color:var(--dash-text-muted);">
          You haven't placed any orders yet. Browse surplus deals to rescue a meal!
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div style="margin-bottom:24px;">
        <h4 style="font-size:0.95rem; font-weight:800; color:var(--dash-text); margin-bottom:12px;">
          🔥 Current Order Details (${currentOrders.length})
        </h4>
        ${currentOrders.length > 0
          ? currentOrders.map(renderOrderCardHtml).join("")
          : `<p style="color:var(--dash-text-muted); font-size:0.88rem; padding:12px 0;">No active/current orders right now.</p>`}
      </div>
      <div>
        <h4 style="font-size:0.95rem; font-weight:800; color:var(--dash-text); margin-bottom:12px;">
          📜 Previous Order Details (${previousOrders.length})
        </h4>
        ${previousOrders.length > 0
          ? previousOrders.map(renderOrderCardHtml).join("")
          : `<p style="color:var(--dash-text-muted); font-size:0.88rem; padding:12px 0;">No previous completed or cancelled orders yet.</p>`}
      </div>
    `;
    return;
  }

  const filtered = custState.orders.filter(o => o.orderStatus === custState.orderFilter);
  setElText("custOrdersCountBadge", `${filtered.length} order${filtered.length === 1 ? "" : "s"}`);

  if (filtered.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:36px; color:var(--dash-text-muted);">
        No orders found for this filter.
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map(renderOrderCardHtml).join("");
}

function renderCustomerHistory() {
  const tbody = document.getElementById("custHistoryTable");
  if (!tbody) return;

  const past = custState.orders.filter(o => ["completed", "cancelled"].includes(o.orderStatus));
  setElText("custHistoryCountBadge", `${past.length} orders`);
  const esc = PlentiGuards.escapeHtml;

  if (past.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:28px; color:var(--dash-text-muted);">No completed or cancelled orders yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = past.map(o => `
    <tr>
      <td><strong>${esc(o.orderId)}</strong></td>
      <td>${esc(o.business?.businessName || "Partner")}</td>
      <td>${(o.items || []).map(i => `${i.quantity}x ${esc(i.title)}`).join(", ")}</td>
      <td><strong>₹${o.totalAmount}</strong></td>
      <td><span class="badge badge-${o.paymentStatus}">${esc(o.paymentStatus)}</span></td>
      <td><span class="badge badge-${o.orderStatus}">${esc(o.orderStatus)}</span></td>
      <td>${new Date(o.createdAt).toLocaleDateString("en-IN")}</td>
    </tr>
  `).join("");
}

// ==================== NOTIFICATIONS ====================
function renderNotifications() {
  const el = document.getElementById("custNotificationsList");
  if (!el) return;
  const esc = PlentiGuards.escapeHtml;

  if (custState.notifications.length === 0) {
    el.innerHTML = `<p style="color:var(--dash-text-muted); padding:16px 0;">You're all caught up! No notifications right now.</p>`;
    return;
  }

  el.innerHTML = custState.notifications.map(n => `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; padding:14px; border-radius:10px; margin-bottom:10px; border:1px solid var(--dash-border); background:${n.isRead ? "#FFFFFF" : "var(--dash-primary-light)"};">
      <div>
        <div style="font-weight:800; font-size:0.9rem; color:var(--dash-text);">${esc(n.title)}</div>
        <div style="font-size:0.84rem; color:var(--dash-text-muted); margin-top:2px;">${esc(n.message)}</div>
        <div style="font-size:0.74rem; color:var(--dash-text-subtle); margin-top:4px;">${new Date(n.createdAt).toLocaleString("en-IN")}</div>
      </div>
      ${!n.isRead ? `<button type="button" class="btn btn-outline btn-sm" onclick="markCustomerNotifRead('${n._id}')">Mark Read</button>` : ""}
    </div>
  `).join("");
}

window.markCustomerNotifRead = async function (id) {
  await PlentiAPI.notifications.markRead(id).catch(() => {});
  await fetchAllCustomerData();
};

window.markAllCustomerNotifsRead = async function () {
  await PlentiAPI.notifications.markAllRead().catch(() => {});
  await fetchAllCustomerData();
};

// ==================== PROFILE FORMS ====================
function initProfileForms() {
  document.getElementById("custProfileForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const res = await PlentiAPI.auth.updateProfile({
        name: document.getElementById("custProfName").value.trim(),
        phone: document.getElementById("custProfPhone").value.trim(),
        city: document.getElementById("custProfCity").value.trim(),
        address: document.getElementById("custProfAddress").value.trim()
      });
      custState.user = res.user;
      localStorage.setItem("plenti_user", JSON.stringify(res.user));
      populateUserChrome();
      PlentiGuards.notify("Profile Saved", "Your customer profile has been updated.", "success");
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById("custPasswordForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const curr = document.getElementById("custCurrPass").value;
    const next = document.getElementById("custNewPass").value;
    try {
      await PlentiAPI.auth.updatePassword(curr, next);
      document.getElementById("custPasswordForm").reset();
      PlentiGuards.notify("Password Updated", "Your password was changed successfully.", "success");
    } catch (err) {
      alert(err.message);
    }
  });
}

// ==================== SIDEBAR & UTILS ====================
function setElText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}
function setInputVal(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val;
}
function initCustomerSidebarToggle() {
  const btn = document.getElementById("custMenuToggle");
  const sb = document.querySelector(".dash-sidebar");
  if (btn && sb) {
    btn.addEventListener("click", () => sb.classList.toggle("open"));
    document.addEventListener("click", e => {
      if (!sb.contains(e.target) && !btn.contains(e.target) && sb.classList.contains("open")) {
        sb.classList.remove("open");
      }
    });
  }
}
function closeMobileSidebar() {
  document.querySelector(".dash-sidebar")?.classList.remove("open");
}
