// Staff portal: login, bookings, drivers, invoices, reports
import { firebaseConfig, company, isConfigured } from "./firebase-config.js";
import { splitOf, holderOf, debtOf, missingOf, sum } from "./money.js";

const $ = (id) => document.getElementById(id);

if (!isConfigured) {
  $("setupView").classList.remove("hidden");
  throw new Error("Firebase config missing");
}

const FB = "https://www.gstatic.com/firebasejs/10.12.2/";
const { initializeApp } = await import(FB + "firebase-app.js");
const {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, createUserWithEmailAndPassword
} = await import(FB + "firebase-auth.js");
const {
  getFirestore, collection, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, arrayUnion, arrayRemove,
  onSnapshot, query, where, serverTimestamp, runTransaction, writeBatch
} = await import(FB + "firebase-firestore.js");
const { getFunctions, httpsCallable } = await import(FB + "firebase-functions.js");

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const functions = getFunctions(app, "asia-southeast1");

// ---------- Shared data ----------
const STATUS = {
  new: "New", confirmed: "Confirmed", assigned: "Assigned", on_the_way: "On the way",
  picked_up: "Picked up", completed: "Completed", cancelled: "Cancelled"
};
// Driver can move a job forward in this order
// Same groups as the booking form on the website
const CATEGORIES = ["", "Budget", "Sedan", "Executive", "Premium", "MPV", "Van"];
const DRIVER_NEXT = { assigned: "on_the_way", on_the_way: "picked_up", picked_up: "completed" };

let me = null;          // current user profile { uid, name, role, ... }
let bookings = [];      // bookings visible to current user
let users = [];         // all staff (admin only)
let offers = [];        // job offers (masked, no customer details)
let unsubs = [];        // live listeners to stop on logout

// ---------- Helpers ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rm = (n) => "RM " + (Number(n) || 0).toFixed(2);
const badge = (s) => `<span class="badge s-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
const todayStr = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD
const fmtDate = (d) => d ? new Date(d + "T00:00").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-";
const waLink = (phone) => "https://wa.me/" + String(phone || "").replace(/[^0-9]/g, "").replace(/^0/, "60");
const byDateDesc = (a, b) => (b.date + b.time).localeCompare(a.date + a.time);
const carLabel = (d) => [d.carBrand, d.carModel].filter(Boolean).join(" ") + (d.plate ? " (" + d.plate + ")" : "");
// Luggage text, empty for old bookings without luggage
const bagText = (b) => b.bagsM == null && b.bagsL == null ? "" : ` · ${Number(b.bagsM) || 0}M + ${Number(b.bagsL) || 0}L bags`;
const drivers = () => users.filter((u) => u.role === "driver" && u.active !== false);

function showMsg(el, text, type = "err") {
  el.innerHTML = text ? `<div class="msg ${type}">${esc(text)}</div>` : "";
}

function authError(code) {
  const map = {
    "auth/invalid-credential": "Wrong email or password.",
    "auth/user-not-found": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/too-many-requests": "Too many tries. Please wait and try again.",
    "auth/email-already-in-use": "This email is already registered.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/invalid-email": "Email is not valid."
  };
  return map[code] || "Something went wrong (" + code + ").";
}

// ---------- Modal ----------
function openModal(html) {
  $("modal").innerHTML = html;
  $("modalBg").classList.remove("hidden");
}
function closeModal() {
  $("modalBg").classList.add("hidden");
  $("modal").innerHTML = "";
}
$("modalBg").addEventListener("click", (e) => { if (e.target.id === "modalBg") closeModal(); });

// ---------- Login / logout ----------
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginBtn").disabled = true;
  showMsg($("loginMsg"), "");
  try {
    await signInWithEmailAndPassword(auth, $("loginEmail").value.trim(), $("loginPass").value);
  } catch (err) {
    showMsg($("loginMsg"), authError(err.code));
  }
  $("loginBtn").disabled = false;
});

$("forgotBtn").addEventListener("click", async () => {
  const email = $("loginEmail").value.trim();
  if (!email) return showMsg($("loginMsg"), "Type your email first, then click Forgot password.");
  try {
    await sendPasswordResetEmail(auth, email);
    showMsg($("loginMsg"), "Password reset email sent. Check your inbox.", "ok");
  } catch (err) {
    showMsg($("loginMsg"), authError(err.code));
  }
});

$("logoutBtn").addEventListener("click", () => signOut(auth));
$("changeLogout").addEventListener("click", () => signOut(auth));

// Driver sets own password after an admin reset
$("changeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pass = $("newPass").value;
  if (pass !== $("newPass2").value) return showMsg($("changeMsg"), "The two passwords are not the same.");
  $("changeBtn").disabled = true;
  showMsg($("changeMsg"), "");
  try {
    const email = auth.currentUser.email;
    await httpsCallable(functions, "setOwnPassword")({ password: pass });
    // Old login is no longer valid, so log in again
    await signOut(auth);
    $("changeForm").reset();
    await signInWithEmailAndPassword(auth, email, pass);
  } catch (err) {
    // Show the error on the screen the user is looking at
    showMsg($(auth.currentUser ? "changeMsg" : "loginMsg"), err.message);
  }
  $("changeBtn").disabled = false;
});

onAuthStateChanged(auth, async (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  me = null;

  if (!user) {
    closeModal();
    $("appView").classList.add("hidden");
    $("changeView").classList.add("hidden");
    $("loginView").classList.remove("hidden");
    return;
  }

  // Load staff profile to know the role
  const snap = await getDoc(doc(db, "users", user.uid));
  const profile = snap.exists() ? snap.data() : null;
  if (!profile || profile.active === false || !["admin", "driver"].includes(profile.role)) {
    await signOut(auth);
    showMsg($("loginMsg"), "This account has no portal access. Please contact the admin.");
    return;
  }

  me = { uid: user.uid, ...profile };
  $("loginView").classList.add("hidden");
  if (me.role === "driver" && me.mustChangePassword === true) {
    $("changeView").classList.remove("hidden");
    return;
  }
  $("appView").classList.remove("hidden");
  $("whoAmI").textContent = `${me.name || user.email} · ${me.role === "admin" ? "Admin" : "Driver"}`;

  if (me.role === "admin") startAdmin();
  else startDriver();
});

// ---------- Tabs ----------
function buildTabs(list) {
  $("tabs").innerHTML = list.map(([key, label]) =>
    `<button class="tab" data-go="${key}">${label}</button>`).join("");
  $("tabs").onclick = (e) => { const b = e.target.closest(".tab"); if (b) goTo(b.dataset.go); };
  goTo(list[0][0]);
}
function goTo(page) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.go === page));
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("hidden", p.dataset.page !== page));
}

// =====================================================
// ADMIN
// =====================================================
function startAdmin() {
  buildTabs([["bookings", "📋 Bookings"], ["drivers", "👤 Drivers"], ["reports", "📊 Reports"]]);

  $("bkStatus").innerHTML = `<option value="">All status</option>` +
    Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");

  unsubs.push(onSnapshot(collection(db, "bookings"), (s) => {
    bookings = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byDateDesc);
    renderBookings(); renderReports();
  }));
  unsubs.push(onSnapshot(collection(db, "users"), (s) => {
    users = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderDrivers(); renderBookings(); renderReports();
  }));
  unsubs.push(onSnapshot(collection(db, "offers"), (s) => {
    offers = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderBookings();
    if (window.refreshApplicants) window.refreshApplicants();
  }));
}

// Driver ids who requested an offer
const requestsFor = (id) => (offers.find((o) => o.id === id)?.requestedBy) || [];

const openOffer = (id) => offers.find((o) => o.id === id && o.status === "open");

// ----- Bookings list -----
["bkSearch", "bkStatus", "bkMonth"].forEach((id) => $(id).addEventListener("input", renderBookings));

function renderBookings() {
  if (me?.role !== "admin") return;
  const q = $("bkSearch").value.trim().toLowerCase();
  const st = $("bkStatus").value;
  const mo = $("bkMonth").value;
  const list = bookings.filter((b) =>
    (!st || b.status === st) &&
    (!mo || (b.date || "").startsWith(mo)) &&
    (!q || [b.name, b.phone, b.from, b.to, b.invoiceNo].join(" ").toLowerCase().includes(q)));

  $("bkTable").innerHTML = list.length ? list.map((b) => `
    <tr>
      <td><b>${esc(fmtDate(b.date))}</b><div class="small">${esc(b.time || "")}</div></td>
      <td>${esc(b.name)}<div class="small">${esc(b.phone)}</div></td>
      <td>${esc(b.from)}<div class="small">→ ${esc(b.to)}</div></td>
      <td>${esc(b.vehicle || "-")}<div class="small">${esc(b.plate || "")} · ${esc(b.pax || "")} pax${bagText(b)}</div></td>
      <td>${esc(b.driverName || "-")}</td>
      <td>${rm(b.price)}<div class="small ${b.paid ? "paid" : "unpaid"}">${b.paid ? "Paid" : "Unpaid"}</div></td>
      <td>${badge(b.status)}${openOffer(b.id) ? `<div style="margin-top:4px"><span class="badge s-confirmed">📢 Offered · ${requestsFor(b.id).length} request(s)</span></div>` : ""}</td>
      <td><button class="btn sm light" data-edit="${b.id}">Open</button></td>
    </tr>`).join("") : `<tr><td colspan="8" class="empty">No bookings found.</td></tr>`;
}

$("bkTable").addEventListener("click", (e) => {
  const id = e.target.dataset.edit;
  if (id) bookingForm(bookings.find((b) => b.id === id));
});
$("newBookingBtn").addEventListener("click", () => bookingForm(null));

// ----- Booking form (create / edit / assign) -----
function bookingForm(b) {
  const isNew = !b;
  b = b || { status: "confirmed", pax: 1, price: 0, paid: false, date: todayStr() };
  const drvOpts = `<option value="">-- Not assigned --</option>` + drivers().map((d) =>
    `<option value="${d.id}" ${d.id === b.driverId ? "selected" : ""}>${esc(d.name)} – ${esc(carLabel(d))}</option>`).join("");
  const split = splitOf(b);
  const holder = holderOf(b);
  const stOpts = Object.entries(STATUS).map(([k, v]) =>
    `<option value="${k}" ${k === b.status ? "selected" : ""}>${v}</option>`).join("");

  openModal(`
    <h3>${isNew ? "New Booking" : "Booking " + esc(b.invoiceNo || "")}</h3>
    <div id="fMsg"></div>
    <div class="row">
      <div class="field"><label>Customer name *</label><input id="fName" value="${esc(b.name)}"></div>
      <div class="field"><label>Phone *</label><input id="fPhone" value="${esc(b.phone)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Pickup *</label><input id="fFrom" value="${esc(b.from)}"></div>
      <div class="field"><label>Destination *</label><input id="fTo" value="${esc(b.to)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Date *</label><input type="date" id="fDate" value="${esc(b.date)}"></div>
      <div class="field"><label>Time</label><input type="time" id="fTime" value="${esc(b.time)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Vehicle type requested</label><input id="fVehicle" value="${esc(b.vehicle)}"></div>
      <div class="field"><label>Passengers</label><input type="number" min="1" id="fPax" value="${esc(b.pax)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Medium luggage</label><input type="number" min="0" id="fBagsM" value="${esc(b.bagsM ?? "")}"></div>
      <div class="field"><label>Large luggage</label><input type="number" min="0" id="fBagsL" value="${esc(b.bagsL ?? "")}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Assign driver</label><select id="fDriver">${drvOpts}</select></div>
      <div class="field"><label>Driver's car</label><input id="fCarInfo" disabled value="${esc(b.carModel ? b.carModel + " (" + b.plate + ")" : "-")}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Customer fare (RM)</label><input type="number" step="0.01" min="0" id="fPrice" value="${esc(b.price)}"></div>
      <div class="field"><label>Deena commission (RM)</label><input type="number" step="0.01" min="0" id="fComm" value="${split ? split.deena : ""}"></div>
    </div>
    <div class="msg ok" id="fShare"></div>
    <div class="field"><label>Status</label><select id="fStatus">${stOpts}</select></div>
    <div class="row">
      <div class="field"><label>Payment</label>
        <select id="fPaid"><option value="0">Unpaid</option><option value="1" ${b.paid ? "selected" : ""}>Paid</option></select></div>
      <div class="field"><label>Payment method</label>
        <select id="fMethod">${["", "Cash", "Bank transfer", "DuitNow", "TNG"].map((m) =>
          `<option ${m === (b.payMethod || "") ? "selected" : ""}>${m}</option>`).join("")}</select></div>
    </div>
    <div class="row">
      <div class="field"><label>Who received the money?</label><select id="fPaidTo">
        <option value="">-- Not set --</option>
        <option value="driver" ${holder === "driver" ? "selected" : ""}>Driver</option>
        <option value="deena" ${holder === "deena" ? "selected" : ""}>Deena</option></select></div>
      <div class="field"><label>Settlement with driver</label><select id="fSettled">
        <option value="0">Not settled</option><option value="1" ${b.settled ? "selected" : ""}>Settled</option></select></div>
    </div>
    <div class="field"><label>Notes</label><textarea id="fNotes">${esc(b.notes)}</textarea></div>
    <div class="foot">
      ${isNew ? "" : `<button class="btn danger left" id="fDel">Delete</button>
        <a class="btn light" href="${waLink(b.phone)}" target="_blank" style="text-decoration:none;">💬 WhatsApp</a>
        <button class="btn light" id="fInv">🧾 Invoice</button>
        ${b.driverId ? `<button class="btn light" id="fNotify">📣 Notify${b.driverNotified && b.customerNotified ? " ✔" : ""}</button>` : ""}
        ${!b.driverId && !["completed", "cancelled"].includes(b.status) ? `<button class="btn light" id="fOffer">📢 ${openOffer(b.id) ? "Job card" : "Offer to drivers"}</button>` : ""}`}
      <button class="btn light" id="fCancel">Close</button>
      <button class="btn" id="fSave">Save</button>
    </div>`);

  $("fCancel").onclick = closeModal;

  // Driver share = fare - commission. Returns null when commission is empty
  const readShare = () => {
    if ($("fComm").value === "") return null;
    return Math.round((Number($("fPrice").value) - Number($("fComm").value)) * 100) / 100;
  };
  const showShare = () => {
    const share = readShare();
    const fare = Number($("fPrice").value) || 0;
    const bad = share !== null && (share < 0 || Number($("fComm").value) < 0);
    const who = $("fPaidTo").value;
    $("fShare").className = "msg " + (bad ? "err" : "ok");
    $("fShare").textContent = bad ? "Commission must be between 0 and the fare."
      : share === null ? (b.payout && !split ? `Driver payout from job offer: ${rm(b.payout)}. Fill in the fare.` : "Fill in the commission to see the driver share.")
      : `Driver share: ${rm(share)}` + (who === "driver" ? ` · Driver pays Deena ${rm(fare - share)}` : who === "deena" ? ` · Deena pays driver ${rm(share)}` : "");
  };
  let commTouched = !!split;
  $("fComm").oninput = () => { commTouched = true; showShare(); };
  $("fPrice").oninput = () => {
    // Payout was set in the job offer, so work out the commission
    const fare = Number($("fPrice").value) || 0;
    if (!commTouched && b.payout) $("fComm").value = fare >= b.payout ? Math.round((fare - b.payout) * 100) / 100 : "";
    showShare();
  };
  $("fPaidTo").onchange = showShare;
  $("fMethod").onchange = () => {
    if ($("fMethod").value === "Cash" && !$("fPaidTo").value) $("fPaidTo").value = "driver";
    showShare();
  };
  showShare();

  // Picking a driver moves status to "assigned"
  $("fDriver").onchange = () => {
    const d = users.find((u) => u.id === $("fDriver").value);
    $("fCarInfo").value = d ? carLabel(d) : "-";
    if ($("fDriver").value && ["new", "confirmed"].includes($("fStatus").value)) $("fStatus").value = "assigned";
  };

  $("fSave").onclick = async () => {
    const drv = users.find((u) => u.id === $("fDriver").value);
    const share = readShare();
    const paid = $("fPaid").value === "1";
    const bags = (id) => $(id).value === "" ? null : Math.max(0, Number($(id).value) || 0);
    const data = {
      name: $("fName").value.trim(), phone: $("fPhone").value.trim(),
      from: $("fFrom").value.trim(), to: $("fTo").value.trim(),
      date: $("fDate").value, time: $("fTime").value,
      vehicle: $("fVehicle").value.trim(), pax: Number($("fPax").value) || 1,
      driverId: drv?.id || "", driverName: drv?.name || "",
      plate: drv?.plate || "", carModel: drv ? [drv.carColor, drv.carBrand, drv.carModel].filter(Boolean).join(" ") : "",
      price: Number($("fPrice").value) || 0, status: $("fStatus").value,
      bagsM: bags("fBagsM"), bagsL: bags("fBagsL"),
      // Keep the payout from the job offer until the commission is filled in
      payout: share ?? (split ? 0 : b.payout || 0), splitSet: share !== null,
      paid, payMethod: $("fMethod").value, paidTo: paid ? $("fPaidTo").value : "",
      settled: paid && $("fSettled").value === "1",
      notes: $("fNotes").value.trim(), updatedAt: serverTimestamp()
    };
    if (!data.name || !data.phone || !data.from || !data.to || !data.date) {
      return showMsg($("fMsg"), "Please fill in all fields marked *.");
    }
    if (share !== null && (data.price <= 0 || share < 0 || share > data.price)) {
      return showMsg($("fMsg"), "Check the fare and commission. Commission must be between 0 and the fare.");
    }
    if (paid && !data.paidTo) return showMsg($("fMsg"), "Please choose who received the money.");
    if (data.settled && (share === null || !data.driverId)) {
      return showMsg($("fMsg"), "Fill in the commission and driver before you mark it as settled.");
    }
    // Amount changed after it was settled, so it must be settled again
    if (b.settled && data.settled && (data.price !== b.price || data.payout !== b.payout || data.paidTo !== holder || data.driverId !== b.driverId)) {
      if (!confirm("This job was already settled. The change will mark it as NOT settled. Continue?")) return;
      data.settled = false;
    }
    if (data.status === "completed" && b.status !== "completed") data.completedAt = serverTimestamp();
    try {
      if (isNew) {
        await addDoc(collection(db, "bookings"), { ...data, email: "", source: "admin", createdAt: serverTimestamp() });
      } else {
        await updateDoc(doc(db, "bookings", b.id), data);
        // Admin assigned a driver by hand, so close the open offer
        if (data.driverId && openOffer(b.id)) {
          await updateDoc(doc(db, "offers", b.id), { status: "closed" });
        }
        if (data.driverId) {
          await saveOrderCard({ ...b, ...data }, drv);
          if (data.driverId !== b.driverId) {
            await updateDoc(doc(db, "bookings", b.id), { driverNotified: false, customerNotified: false });
            closeModal();
            return notifyPanel(b.id);
          }
        }
      }
      closeModal();
    } catch (err) {
      showMsg($("fMsg"), "Save failed: " + err.message);
    }
  };

  if (!isNew) {
    $("fDel").onclick = async () => {
      if (!confirm("Delete this booking? This cannot be undone.")) return;
      await deleteDoc(doc(db, "bookings", b.id));
      closeModal();
    };
    $("fInv").onclick = () => printInvoice(b.id);
    if ($("fNotify")) $("fNotify").onclick = () => notifyPanel(b.id);
    if ($("fOffer")) $("fOffer").onclick = () => {
      // Use values on screen, so admin does not need to save first
      b = { ...b, date: $("fDate").value, time: $("fTime").value, vehicle: $("fVehicle").value.trim(),
        pax: Number($("fPax").value) || 1, bagsM: $("fBagsM").value === "" ? null : Number($("fBagsM").value),
        bagsL: $("fBagsL").value === "" ? null : Number($("fBagsL").value),
        price: Number($("fPrice").value) || 0, payout: Math.max(0, readShare() ?? (b.payout || 0)) };
      offerForm(b);
    };
  }
}

// ----- Job offer (masked job card for drivers) -----
// Only safe fields are copied to "offers". Name, phone, full address and customer price stay in "bookings".
const offerLink = (id) => location.origin + location.pathname + "#offer=" + id;

function offerText(o) {
  return "🚖 JOB OFFER – Deena Trans\n\n"
    + "📅 " + fmtDate(o.date) + (o.time ? ", " + o.time : "") + "\n"
    + "📍 " + o.pickupArea + " → " + o.dropArea + "\n"
    + "🚗 " + (o.vehicle || "Any") + " · " + o.pax + " pax" + bagText(o) + "\n"
    + "💰 Payout: " + rm(o.payout) + "\n"
    + (o.driverNote ? "📝 " + o.driverNote + "\n" : "")
    + "\nInterested? Tap to request this job:\n" + offerLink(o.id);
}

function offerForm(b) {
  const o = offers.find((x) => x.id === b.id);
  const live = o && o.status === "open";
  const v = live ? o : { pickupArea: b.from, dropArea: b.to, date: b.date, time: b.time,
    vehicle: b.vehicle, pax: b.pax, bagsM: b.bagsM, bagsL: b.bagsL, payout: b.payout, driverNote: "" };

  openModal(`
    <h3>📢 Offer job to drivers</h3>
    <div class="msg ok">Drivers will NOT see customer name, phone, full address or customer price.
      Write only the general area below (e.g. "KLIA T1", "Bukit Bintang area").</div>
    <div id="oMsg"></div>
    <div class="row">
      <div class="field"><label>Pickup area *</label><input id="oFrom" value="${esc(v.pickupArea)}"></div>
      <div class="field"><label>Drop-off area *</label><input id="oTo" value="${esc(v.dropArea)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Date</label><input type="date" id="oDate" value="${esc(v.date)}"></div>
      <div class="field"><label>Time</label><input type="time" id="oTime" value="${esc(v.time)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Vehicle</label><input id="oVeh" value="${esc(v.vehicle)}"></div>
      <div class="field"><label>Passengers</label><input type="number" min="1" id="oPax" value="${esc(v.pax)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Driver share (RM) *${b.price ? " · fare " + rm(b.price) : ""}</label><input type="number" step="0.01" min="0" id="oPay" value="${esc(v.payout || "")}"></div>
      <div class="field"><label>Note for driver</label><input id="oNote" value="${esc(v.driverNote)}" placeholder="e.g. 2 big luggage"></div>
    </div>
    <div id="oApplicants"></div>
    <div id="oCard"></div>
    <div class="foot">
      ${live ? `<button class="btn danger left" id="oStop">Stop offer</button>` : ""}
      <button class="btn light" id="oClose">Close</button>
      <button class="btn" id="oSave">${live ? "Update offer" : "Create offer"}</button>
    </div>`);

  // Show job card text with share buttons
  const showCard = (offer) => {
    const text = offerText(offer);
    $("oCard").innerHTML = `
      <label>Job card (send to drivers' WhatsApp group)</label>
      <textarea id="oText" readonly style="min-height:170px">${esc(text)}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 14px">
        <button class="btn sm" id="oCopy">📋 Copy</button>
        <a class="btn sm light" style="text-decoration:none" target="_blank"
          href="https://wa.me/?text=${encodeURIComponent(text)}">💬 Share to WhatsApp</a>
      </div>`;
    $("oCopy").onclick = async () => {
      try { await navigator.clipboard.writeText(text); } catch { $("oText").select(); document.execCommand("copy"); }
      $("oCopy").textContent = "✔ Copied";
    };
  };
  if (live) showCard(o);

  // List of drivers who requested this job. Admin picks one.
  window.refreshApplicants = () => {
    if (!$("oApplicants")) return (window.refreshApplicants = null);
    const list = requestsFor(b.id);
    $("oApplicants").innerHTML = `<label>Driver requests (${list.length})</label>` + (list.length ? `
      <div class="table-wrap" style="margin-bottom:14px"><table>
        <thead><tr><th></th><th>Driver</th><th>Car</th><th>Jobs done</th><th></th></tr></thead>
        <tbody>${list.map((uid) => {
          const u = users.find((x) => x.id === uid) || { name: "(removed driver)" };
          const done = bookings.filter((x) => x.driverId === uid && x.status === "completed").length;
          return `<tr>
            <td>${u.carPhoto ? `<img src="${u.carPhoto}" alt="" style="width:64px;height:44px;object-fit:cover;border-radius:6px">` : ""}</td>
            <td><b>${esc(u.name)}</b><div class="small">${esc(u.phone || "")}</div></td>
            <td>${esc(carLabel(u))}<div class="small">${esc(u.carCategory || "")} · ${esc(u.seats || "-")} seats</div></td>
            <td>${done}</td>
            <td style="white-space:nowrap">
              ${u.phone ? `<a class="btn sm light" style="text-decoration:none" target="_blank" href="${waLink(u.phone)}">💬</a>` : ""}
              <button class="btn sm" data-approve="${esc(uid)}">Approve</button>
            </td></tr>`;
        }).join("")}</tbody></table></div>`
      : `<div class="small" style="color:var(--gr400);margin-bottom:14px">No requests yet.</div>`);
  };
  window.refreshApplicants();

  $("oApplicants").addEventListener("click", async (e) => {
    const uid = e.target.dataset.approve;
    if (!uid) return;
    const d = users.find((x) => x.id === uid);
    if (!d || !confirm(`Give this job to ${d.name}?`)) return;
    try {
      const fresh = (await getDoc(doc(db, "bookings", b.id))).data();
      const upd = {
        driverId: d.id, driverName: d.name || "", plate: d.plate || "",
        carModel: [d.carColor, d.carBrand, d.carModel].filter(Boolean).join(" "),
        payout: Number($("oPay").value) || b.payout || 0,
        status: "assigned", driverNotified: false, customerNotified: false, updatedAt: serverTimestamp()
      };
      await updateDoc(doc(db, "bookings", b.id), upd);
      await updateDoc(doc(db, "offers", b.id), { status: "assigned", driverId: d.id, driverName: d.name || "" });
      await saveOrderCard({ ...fresh, id: b.id, ...upd }, d);
      closeModal();
      notifyPanel(b.id);
    } catch (err) {
      showMsg($("oMsg"), "Could not assign: " + err.message);
    }
  });

  $("oClose").onclick = closeModal;
  $("oSave").onclick = async () => {
    const offer = {
      pickupArea: $("oFrom").value.trim(), dropArea: $("oTo").value.trim(),
      date: $("oDate").value, time: $("oTime").value, vehicle: $("oVeh").value.trim(),
      pax: Number($("oPax").value) || 1, payout: Number($("oPay").value) || 0,
      bagsM: b.bagsM ?? null, bagsL: b.bagsL ?? null,
      driverNote: $("oNote").value.trim(), status: "open", driverId: "", driverName: "",
      requestedBy: live ? (o.requestedBy || []) : [], createdAt: serverTimestamp()
    };
    if (!offer.pickupArea || !offer.dropArea || !offer.payout) {
      return showMsg($("oMsg"), "Pickup area, drop-off area and driver share are required.");
    }
    if (b.price && offer.payout > b.price) return showMsg($("oMsg"), "Driver share cannot be more than the fare.");
    try {
      await setDoc(doc(db, "offers", b.id), offer);
      await updateDoc(doc(db, "bookings", b.id), { payout: offer.payout, price: b.price || 0, updatedAt: serverTimestamp() });
      showMsg($("oMsg"), "Offer is live. Share the job card below.", "ok");
      showCard({ ...offer, id: b.id });
    } catch (err) {
      showMsg($("oMsg"), "Could not save offer: " + err.message);
    }
  };
  if (live) $("oStop").onclick = async () => {
    await updateDoc(doc(db, "offers", b.id), { status: "closed" });
    closeModal();
  };
}

// Resize image to max 1000px and save as JPEG text
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  const img = await new Promise((ok, fail) => {
    const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url;
  });
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  let q = 0.75, out = c.toDataURL("image/jpeg", q);
  while (out.length > 300000 && q > 0.3) { q -= 0.1; out = c.toDataURL("image/jpeg", q); }
  return out;
}

// ----- Order card for customer -----
// Public page order.html?c=TOKEN shows only customer-facing details
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  (n) => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[n % 56]).join("");
const siteBase = () => location.origin + location.pathname.replace(/[^/]*$/, "");
const orderLink = (token) => siteBase() + "order.html?c=" + token;
const bookingRef = (b) => b.invoiceNo || "DT-" + b.id.slice(0, 6).toUpperCase();

async function saveOrderCard(b, d) {
  d = d || users.find((u) => u.id === b.driverId) || {};
  const token = b.orderToken || randomToken();
  await setDoc(doc(db, "orderCards", token), {
    ref: bookingRef(b), customerName: b.name || "", date: b.date || "", time: b.time || "",
    from: b.from || "", to: b.to || "", pax: b.pax || 1,
    price: b.price || 0, paid: !!b.paid, payMethod: b.payMethod || "",
    driverId: d.id || b.driverId || "", driverName: d.name || b.driverName || "", driverPhone: d.phone || "",
    car: [d.carColor, d.carBrand, d.carModel].filter(Boolean).join(" "), plate: d.plate || "",
    carPhoto: d.carPhoto || "", status: b.status || "assigned",
    companyPhone: company.phone, updatedAt: serverTimestamp()
  });
  if (!b.orderToken) await updateDoc(doc(db, "bookings", b.id), { orderToken: token });
  return token;
}

function driverMessage(b, d) {
  return "Salam " + (d.name || "") + ", job ini diberikan kepada anda ✅\n\n"
    + "📅 " + fmtDate(b.date) + (b.time ? ", " + b.time : "") + "\n"
    + "📍 " + b.from + "\n🏁 " + b.to + "\n"
    + "👤 " + b.name + " · " + b.phone + " · " + b.pax + " pax" + bagText(b) + "\n"
    + (b.notes ? "📝 " + b.notes + "\n" : "")
    + "💰 Bahagian anda: " + rm(b.payout) + " · Pelanggan bayar: " + rm(b.price) + (b.paid ? " (sudah dibayar)" : "") + "\n\n"
    + "Butiran penuh & update status:\n" + siteBase() + "portal.html";
}

function customerMessage(b, d) {
  return "Deena Trans – Booking Confirmed ✅\n"
    + "Ref: " + bookingRef(b) + "\n\n"
    + "Hi " + b.name + ", your driver has been assigned.\n\n"
    + "📅 " + fmtDate(b.date) + (b.time ? ", " + b.time : "") + "\n"
    + "📍 " + b.from + " → " + b.to + "\n"
    + "🚗 " + d.name + " · " + [d.carColor, d.carBrand, d.carModel].filter(Boolean).join(" ") + " · " + (d.plate || "") + "\n"
    + "📞 Driver: " + (d.phone || "-") + "\n\n"
    + "View your order card & live status:\n" + orderLink(b.orderToken) + "\n\n"
    + "Questions? Call " + company.phone;
}

// Panel to tell driver and customer after a driver is assigned
async function notifyPanel(id) {
  const b = { id, ...(await getDoc(doc(db, "bookings", id))).data() };
  const d = users.find((u) => u.id === b.driverId) || {};
  if (!b.orderToken) b.orderToken = await saveOrderCard(b, d);
  const viaEmail = b.source === "email" && b.email;
  const dMsg = driverMessage(b, d);
  const cMsg = customerMessage(b, d);
  const custHref = viaEmail
    ? "mailto:" + b.email + "?subject=" + encodeURIComponent("Booking Confirmed – " + bookingRef(b)) + "&body=" + encodeURIComponent(cMsg)
    : waLink(b.phone) + "?text=" + encodeURIComponent(cMsg);

  openModal(`
    <h3>📣 Notify driver &amp; customer</h3>
    <p style="color:var(--gr600);margin-bottom:16px">Job ${esc(bookingRef(b))} is assigned to <b>${esc(d.name)}</b>. Send both messages below.</p>

    <div class="card" style="margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
        <b>1. Driver (WhatsApp)</b><span id="nD">${b.driverNotified ? '<span class="badge s-completed">✔ Sent</span>' : ""}</span>
      </div>
      <textarea readonly style="min-height:150px">${esc(dMsg)}</textarea>
      <a class="btn sm" style="text-decoration:none;display:inline-block;margin-top:8px" target="_blank" id="nDBtn"
        href="${waLink(d.phone)}?text=${encodeURIComponent(dMsg)}">💬 Send to driver</a>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
        <b>2. Customer (${viaEmail ? "Email" : "WhatsApp"})</b><span id="nC">${b.customerNotified ? '<span class="badge s-completed">✔ Sent</span>' : ""}</span>
      </div>
      <textarea readonly style="min-height:150px">${esc(cMsg)}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <a class="btn sm" style="text-decoration:none" target="_blank" id="nCBtn" href="${custHref}">${viaEmail ? "✉️ Email customer" : "💬 Send to customer"}</a>
        <a class="btn sm light" style="text-decoration:none" target="_blank" href="${orderLink(b.orderToken)}">👁 Preview order card</a>
      </div>
    </div>
    <div class="foot"><button class="btn" id="nDone">Done</button></div>`);

  const tick = (key, el) => async () => {
    $(el).innerHTML = '<span class="badge s-completed">✔ Sent</span>';
    await updateDoc(doc(db, "bookings", id), { [key]: true });
  };
  $("nDBtn").addEventListener("click", tick("driverNotified", "nD"));
  $("nCBtn").addEventListener("click", tick("customerNotified", "nC"));
  $("nDone").onclick = closeModal;
}

// ----- Invoice -----
// Gives each booking a running number like DT-2026-0001 (only once)
async function ensureInvoiceNo(id) {
  return runTransaction(db, async (tx) => {
    const bRef = doc(db, "bookings", id);
    const bSnap = await tx.get(bRef);
    if (bSnap.data().invoiceNo) return bSnap.data().invoiceNo;
    const year = new Date().getFullYear();
    const cRef = doc(db, "counters", "invoice-" + year);
    const cSnap = await tx.get(cRef);
    const next = (cSnap.exists() ? cSnap.data().last : 0) + 1;
    const no = `DT-${year}-${String(next).padStart(4, "0")}`;
    tx.set(cRef, { last: next });
    tx.update(bRef, { invoiceNo: no, invoiceDate: todayStr() });
    return no;
  });
}

async function printInvoice(id) {
  const w = window.open("", "_blank"); // open first so popup is not blocked
  try {
    await ensureInvoiceNo(id);
  } catch (err) {
    w.close();
    return alert("Could not create invoice: " + err.message);
  }
  const b = (await getDoc(doc(db, "bookings", id))).data();
  w.document.write(`<!DOCTYPE html><html><head><title>${esc(b.invoiceNo)}</title>
  <style>
    body{font-family:Arial,sans-serif;color:#1E2B23;max-width:720px;margin:30px auto;padding:0 20px;font-size:14px}
    .top{display:flex;justify-content:space-between;border-bottom:3px solid #29915F;padding-bottom:14px;margin-bottom:20px}
    h1{color:#29915F;margin:0;font-size:26px} h2{margin:0 0 4px}
    table{width:100%;border-collapse:collapse;margin:20px 0} th,td{padding:10px;border-bottom:1px solid #ddd;text-align:left}
    th{background:#EAF7F0} .r{text-align:right} .tot td{font-weight:bold;font-size:16px;border-top:2px solid #29915F}
    .stamp{display:inline-block;padding:6px 14px;border:2px solid;border-radius:6px;font-weight:bold}
    .foot{margin-top:40px;color:#888;font-size:12px;text-align:center}
    @media print{.noprint{display:none}}
  </style></head><body>
  <div class="noprint" style="text-align:right;margin-bottom:10px"><button onclick="print()">🖨 Print / Save PDF</button></div>
  <div class="top">
    <div><h2>${esc(company.name)}</h2>${esc(company.email)}<br>${esc(company.phone)}<br>${esc(company.website)}</div>
    <div style="text-align:right"><h1>${b.paid ? "RECEIPT" : "INVOICE"}</h1>
      No: <b>${esc(b.invoiceNo)}</b><br>Date: ${esc(fmtDate(b.invoiceDate))}</div>
  </div>
  <b>Bill to:</b><br>${esc(b.name)}<br>${esc(b.phone)}${b.email ? "<br>" + esc(b.email) : ""}
  <table>
    <tr><th>Description</th><th class="r">Amount</th></tr>
    <tr><td>Transfer: ${esc(b.from)} → ${esc(b.to)}<br>
      <small>${esc(fmtDate(b.date))} ${esc(b.time || "")} · ${esc(b.carModel || b.vehicle || "")} · ${esc(b.pax)} pax</small></td>
      <td class="r">${rm(b.price)}</td></tr>
    <tr class="tot"><td>Total</td><td class="r">${rm(b.price)}</td></tr>
  </table>
  <span class="stamp" style="color:${b.paid ? "#29915F" : "#C0392B"}">${b.paid ? "PAID" + (b.payMethod ? " – " + esc(b.payMethod) : "") : "UNPAID"}</span>
  <div class="foot">Thank you for riding with ${esc(company.name)}.<br>This is a computer-generated document.</div>
  </body></html>`);
  w.document.close();
}

// ----- Drivers / staff -----
function renderDrivers() {
  $("drvTable").innerHTML = users.length ? users.map((u) => `
    <tr>
      <td><b>${esc(u.name)}</b><div class="small">${esc(u.email)}</div></td><td>${esc(u.phone || "-")}</td>
      <td>${u.role === "admin" ? "-" : `${esc(u.carCategory || "")} · ${esc(u.carColor || "")} ${esc(u.carBrand || "")} ${esc(u.carModel || "")}
        <div class="small">${esc(u.plate || "")} · ${esc(u.seats || "-")} seats</div>`}</td>
      <td>${u.role === "admin" ? "Admin" : "Driver"}</td>
      <td>${u.active === false ? '<span class="badge s-cancelled">Inactive</span>' : '<span class="badge s-completed">Active</span>'}</td>
      <td>${u.id === me.uid ? "" : `<button class="btn sm light" data-user="${u.id}">Edit</button>`}</td>
    </tr>`).join("") : `<tr><td colspan="6" class="empty">No staff yet.</td></tr>`;
}

$("drvTable").addEventListener("click", (e) => {
  const id = e.target.dataset.user;
  if (id) userForm(users.find((u) => u.id === id));
});
$("newDriverBtn").addEventListener("click", () => userForm(null));

function userForm(u) {
  const isNew = !u;
  u = u || { role: "driver", active: true };
  openModal(`
    <h3>${isNew ? "Add Driver / Staff" : "Edit " + esc(u.name)}</h3>
    <div id="uMsg"></div>
    <div class="row">
      <div class="field"><label>Name *</label><input id="uName" value="${esc(u.name)}"></div>
      <div class="field"><label>Phone</label><input id="uPhone" value="${esc(u.phone)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Vehicle category</label><select id="uCat">${CATEGORIES.map((c) =>
        `<option ${c === (u.carCategory || "") ? "selected" : ""}>${c}</option>`).join("")}</select></div>
      <div class="field"><label>Brand</label><input id="uBrand" value="${esc(u.carBrand)}" placeholder="e.g. Toyota"></div>
    </div>
    <div class="row">
      <div class="field"><label>Model</label><input id="uModel" value="${esc(u.carModel)}" placeholder="e.g. Vios"></div>
      <div class="field"><label>Seats</label><input type="number" min="1" id="uSeats" value="${esc(u.seats)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Registration no. (plate)</label><input id="uPlate" value="${esc(u.plate)}" placeholder="e.g. WXX 1234"></div>
      <div class="field"><label>Colour</label><input id="uColor" value="${esc(u.carColor)}" placeholder="e.g. White"></div>
    </div>
    <div class="field">
      <label>Vehicle photo (shown to customer)</label>
      <input type="file" id="uPhoto" accept="image/*">
      <img id="uPhotoPrev" src="${u.carPhoto || ""}" alt=""
        style="margin-top:8px;max-width:100%;max-height:200px;border-radius:8px;${u.carPhoto ? "" : "display:none"}">
    </div>
    ${isNew ? `
    <div class="row">
      <div class="field"><label>Email (for login) *</label><input type="email" id="uEmail"></div>
      <div class="field"><label>Temporary password *</label><input id="uPass" placeholder="min 6 characters"></div>
    </div>` : ""}
    <div class="row">
      <div class="field"><label>Role</label><select id="uRole">
        <option value="driver" ${u.role === "driver" ? "selected" : ""}>Driver</option>
        <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option></select></div>
      <div class="field"><label>Status</label><select id="uActive">
        <option value="1">Active</option><option value="0" ${u.active === false ? "selected" : ""}>Inactive (cannot log in)</option></select></div>
    </div>
    <div class="foot">
      ${!isNew && u.role === "driver" ? `<button class="btn light left" id="uReset">🔑 Reset password</button>` : ""}
      <button class="btn light" id="uCancel">Close</button>
      <button class="btn" id="uSave">Save</button>
    </div>`);

  $("uCancel").onclick = closeModal;
  if ($("uReset")) $("uReset").onclick = () => resetPassword(u);
  // Shrink photo so it fits in the database (about 100KB)
  let newPhoto = null;
  $("uPhoto").onchange = async () => {
    const file = $("uPhoto").files[0];
    if (!file) return;
    try {
      newPhoto = await shrinkPhoto(file);
      $("uPhotoPrev").src = newPhoto;
      $("uPhotoPrev").style.display = "block";
    } catch {
      showMsg($("uMsg"), "Could not read this photo. Please try another one.");
    }
  };

  $("uSave").onclick = async () => {
    const data = {
      name: $("uName").value.trim(), phone: $("uPhone").value.trim(),
      role: $("uRole").value, active: $("uActive").value === "1",
      carCategory: $("uCat").value, carBrand: $("uBrand").value.trim(), carModel: $("uModel").value.trim(),
      seats: Number($("uSeats").value) || null, plate: $("uPlate").value.trim().toUpperCase(), carColor: $("uColor").value.trim()
    };
    if (newPhoto) data.carPhoto = newPhoto;
    if (isNew && data.role === "driver" && !newPhoto) return showMsg($("uMsg"), "Please add a vehicle photo.");
    if (!data.name) return showMsg($("uMsg"), "Name is required.");
    $("uSave").disabled = true;
    try {
      if (isNew) {
        const email = $("uEmail").value.trim();
        const pass = $("uPass").value;
        if (!email || pass.length < 6) {
          $("uSave").disabled = false;
          return showMsg($("uMsg"), "Email and a password of at least 6 characters are required.");
        }
        // Use a second app so the admin stays logged in
        const tmpApp = initializeApp(firebaseConfig, "tmp-" + Date.now());
        const tmpAuth = getAuth(tmpApp);
        let cred;
        try {
          cred = await createUserWithEmailAndPassword(tmpAuth, email, pass);
        } catch (err) {
          // Login account may already exist from an earlier failed save
          if (err.code !== "auth/email-already-in-use") throw err;
          cred = await signInWithEmailAndPassword(tmpAuth, email, pass);
        }
        await signOut(tmpAuth);
        await setDoc(doc(db, "users", cred.user.uid), { ...data, email, createdAt: serverTimestamp() });
      } else {
        await updateDoc(doc(db, "users", u.id), data);
      }
      closeModal();
    } catch (err) {
      $("uSave").disabled = false;
      showMsg($("uMsg"), err.code ? authError(err.code) : err.message);
    }
  };
}

// Give a driver a temporary password. It is shown only once.
async function resetPassword(u) {
  if (!confirm(`Reset password for ${u.name}? The old password will stop working.`)) return;
  $("uReset").disabled = true;
  try {
    const res = await httpsCallable(functions, "resetDriverPassword")({ uid: u.id });
    const text = "Deena Trans Portal\n\nYour temporary password: " + res.data.password
      + "\nLogin: " + location.origin + location.pathname
      + "\n\nYou must set your own password after login.";
    openModal(`
      <h3>🔑 Temporary password</h3>
      <div class="msg ok">Copy this now. It will not be shown again.</div>
      <p>${esc(u.name)} · ${esc(u.email)}</p>
      <p id="tmpPass" style="font:700 24px monospace;margin:14px 0">${esc(res.data.password)}</p>
      <div class="foot">
        <button class="btn light" id="pCopy">📋 Copy</button>
        ${u.phone ? `<a class="btn" style="text-decoration:none" target="_blank"
          href="${waLink(u.phone)}?text=${encodeURIComponent(text)}">💬 Send by WhatsApp</a>` : ""}
        <button class="btn light" id="pClose">Close</button>
      </div>`);
    $("pClose").onclick = closeModal;
    $("pCopy").onclick = async () => {
      try { await navigator.clipboard.writeText(res.data.password); $("pCopy").textContent = "✔ Copied"; }
      catch { alert("Please copy the password by hand."); }
    };
  } catch (err) {
    if ($("uReset")) $("uReset").disabled = false;
    if ($("uMsg")) showMsg($("uMsg"), "Reset failed: " + err.message);
  }
}

// ----- Reports -----
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2026, i, 1).toLocaleString("en", { month: "short" }));
$("repMonth").innerHTML = `<option value="">All months</option>` +
  MONTHS.map((m, i) => `<option value="${String(i + 1).padStart(2, "0")}">${m}</option>`).join("");
["repYear", "repMonth"].forEach((id) => $(id).addEventListener("change", renderReports));

// Start of the date for the selected year and month
const repPeriod = () => $("repYear").value + ($("repMonth").value ? "-" + $("repMonth").value : "");
const driverKey = (b) => b.driverId || "none";

function renderReports() {
  if (me?.role !== "admin") return;
  // Year list from bookings
  const years = [...new Set(bookings.map((b) => (b.date || "").slice(0, 4)).filter(Boolean))];
  const thisYear = String(new Date().getFullYear());
  if (!years.includes(thisYear)) years.push(thisYear);
  years.sort().reverse();
  const picked = $("repYear").value || thisYear;
  $("repYear").innerHTML = years.map((y) => `<option ${y === picked ? "selected" : ""}>${esc(y)}</option>`).join("");

  const inPeriod = bookings.filter((b) => (b.date || "").startsWith(repPeriod()));
  const done = inPeriod.filter((b) => b.status === "completed");
  const counted = done.filter((b) => b.paid && splitOf(b));
  const unpaid = done.filter((b) => !b.paid);
  const debts = bookings.filter(debtOf);

  $("repStats").innerHTML = [
    ["Total fares", rm(sum(counted, (b) => splitOf(b).fare))],
    ["Drivers' share", rm(sum(counted, (b) => splitOf(b).driver))],
    ["Deena commission", rm(sum(counted, (b) => splitOf(b).deena))],
    ["Completed jobs", done.length],
    ["Not paid yet", `${rm(sum(unpaid, (b) => b.price))} (${unpaid.length})`],
    ["Open bookings", inPeriod.filter((b) => !["completed", "cancelled"].includes(b.status)).length],
    ["Drivers must pay Deena (all dates)", rm(sum(debts, (b) => debtOf(b).toDeena))],
    ["Deena must pay drivers (all dates)", rm(sum(debts, (b) => debtOf(b).toDriver))]
  ].map(([l, v]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join("");

  // Completed jobs that need more information
  const missing = done.filter(missingOf);
  $("repMissing").innerHTML = missing.length ? `
    <div class="card" style="margin-bottom:18px">
      <h3 style="margin-bottom:6px">⚠ Please complete ${missing.length} job(s)</h3>
      <p class="small" style="margin-bottom:10px">Jobs without a fare or commission are not in the totals.</p>
      <div class="table-wrap"><table><tbody>${missing.map((b) => `
        <tr><td>${esc(fmtDate(b.date))}</td><td>${esc(b.name)}</td><td>${esc(b.driverName || "-")}</td><td>${rm(b.price)}</td>
          <td>${missingOf(b)}</td><td><button class="btn sm light" data-open="${b.id}">Open</button></td></tr>`).join("")}
      </tbody></table></div>
    </div>` : "";

  // One row per driver, also drivers with old money to settle
  const keys = [...new Set([...counted, ...debts].map(driverKey))];
  const rows = keys.map((key) => {
    const mine = counted.filter((b) => driverKey(b) === key);
    const owed = debts.filter((b) => driverKey(b) === key);
    const any = mine[0] || owed[0];
    return {
      key, name: users.find((u) => u.id === key)?.name || any.driverName || "Not assigned", jobs: mine.length,
      fare: sum(mine, (b) => splitOf(b).fare), driver: sum(mine, (b) => splitOf(b).driver), deena: sum(mine, (b) => splitOf(b).deena),
      count: owed.length, net: sum(owed, (b) => debtOf(b).toDriver - debtOf(b).toDeena)
    };
  }).sort((a, b) => b.deena - a.deena);
  $("repDrivers").innerHTML = rows.length ? rows.map((r) => `
    <tr><td><b>${esc(r.name)}</b></td><td>${r.jobs}</td><td>${rm(r.fare)}</td><td>${rm(r.driver)}</td><td><b>${rm(r.deena)}</b></td>
      <td>${r.count ? `${netText(r.net)}<div class="small">${r.count} job(s)</div>` : "Settled"}</td>
      <td>${r.count ? `<button class="btn sm light" data-settle="${esc(r.key)}">Mark settled</button>` : ""}</td></tr>`).join("")
    : `<tr><td colspan="7" class="empty">No completed and paid jobs in this period.</td></tr>`;

  // Commission per month of the selected year
  const yearJobs = bookings.filter((b) => (b.date || "").startsWith(picked) && b.status === "completed" && b.paid && splitOf(b));
  const months = MONTHS.map((label, i) => {
    const list = yearJobs.filter((b) => b.date.startsWith(picked + "-" + String(i + 1).padStart(2, "0")));
    return { label, jobs: list.length, total: sum(list, (b) => splitOf(b).deena) };
  });
  const max = Math.max(1, ...months.map((m) => m.total));
  $("repMonths").innerHTML = months.map((m) => `
    <div class="bar-row"><span>${m.label} <span class="small">(${m.jobs})</span></span>
      <div class="bar-track"><div class="bar-fill" style="width:${(m.total / max) * 100}%"></div></div>
      <span style="text-align:right">${rm(m.total)}</span></div>`).join("");
}

const netText = (net) => net > 0 ? "Deena pays " + rm(net) : net < 0 ? "Driver pays " + rm(-net) : "Balanced, " + rm(0);

$("repMissing").addEventListener("click", (e) => {
  const id = e.target.dataset.open;
  if (id) bookingForm(bookings.find((b) => b.id === id));
});

// Mark all money of one driver as settled
$("repDrivers").addEventListener("click", async (e) => {
  const key = e.target.dataset.settle;
  if (!key) return;
  const list = bookings.filter((b) => debtOf(b) && driverKey(b) === key);
  const net = sum(list, (b) => debtOf(b).toDriver - debtOf(b).toDeena);
  if (!confirm(`${list[0].driverName}: ${netText(net)} for ${list.length} job(s).\n\nHas this been paid? Mark as settled?`)) return;
  e.target.disabled = true;
  try {
    // A batch can hold 500 writes
    for (let i = 0; i < list.length; i += 400) {
      const batch = writeBatch(db);
      list.slice(i, i + 400).forEach((b) => batch.update(doc(db, "bookings", b.id), { settled: true, settledAt: serverTimestamp() }));
      await batch.commit();
    }
  } catch (err) {
    e.target.disabled = false;
    alert("Could not save: " + err.message);
  }
});

// Export bookings of selected year as CSV (opens in Excel)
$("csvBtn").addEventListener("click", () => {
  const y = repPeriod();
  const cols = ["invoiceNo", "date", "time", "name", "phone", "from", "to", "vehicle", "plate", "pax", "bagsM", "bagsL", "driverName", "price", "payout", "commission", "paid", "payMethod", "paidTo", "settled", "status", "notes"];
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.join(",")].concat(
    bookings.filter((b) => (b.date || "").startsWith(y)).map((b) => {
      const row = { ...b, commission: splitOf(b)?.deena, paidTo: b.paid ? holderOf(b) : "" };
      return cols.map((c) => cell(row[c])).join(",");
    }));
  const blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `deenatrans-bookings-${y}.csv`;
  a.click();
});

// =====================================================
// DRIVER
// =====================================================
function startDriver() {
  buildTabs([["offers", "📢 Job Offers"], ["myjobs", "🚗 My Jobs"], ["earnings", "💰 Earnings"]]);
  // Open offers + offers this driver requested (to show the result)
  let openList = [], mine = [];
  const merge = () => {
    const map = new Map();
    [...mine, ...openList].forEach((o) => map.set(o.id, o));
    offers = [...map.values()];
    renderOffers();
  };
  unsubs.push(onSnapshot(query(collection(db, "offers"), where("status", "==", "open")), (s) => {
    openList = s.docs.map((d) => ({ id: d.id, ...d.data() })); merge();
  }));
  unsubs.push(onSnapshot(query(collection(db, "offers"), where("requestedBy", "array-contains", me.uid)), (s) => {
    mine = s.docs.map((d) => ({ id: d.id, ...d.data() })); merge();
  }));
  // Opened from a job card link
  if (location.hash.startsWith("#offer=")) goTo("offers");
  const q = query(collection(db, "bookings"), where("driverId", "==", me.uid));
  unsubs.push(onSnapshot(q, (s) => {
    bookings = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderJobs(); renderEarnings();
  }));
}

$("jobFilter").addEventListener("change", renderJobs);

function renderJobs() {
  const f = $("jobFilter").value;
  const today = todayStr();
  let list = bookings.filter((b) => b.status !== "cancelled");
  if (f === "active") list = list.filter((b) => b.status !== "completed");
  if (f === "today") list = list.filter((b) => b.date === today);
  if (f === "completed") list = list.filter((b) => b.status === "completed");
  // Active jobs: soonest first. Others: newest first.
  list.sort(f === "active" || f === "today" ? (a, b) => -byDateDesc(a, b) : byDateDesc);

  const month = today.slice(0, 7);
  const doneMonth = bookings.filter((b) => b.status === "completed" && (b.date || "").startsWith(month));
  $("jobStats").innerHTML = [
    ["Today", bookings.filter((b) => b.date === today && b.status !== "cancelled").length],
    ["Active", bookings.filter((b) => !["completed", "cancelled"].includes(b.status)).length],
    ["Done this month", doneMonth.length]
  ].map(([l, v]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join("");

  $("jobList").innerHTML = list.length ? list.map((b) => {
    const next = DRIVER_NEXT[b.status];
    const maps = "https://www.google.com/maps/dir/?api=1&destination=";
    return `
    <div class="job">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:8px">
        <div class="when">${esc(fmtDate(b.date))} · ${esc(b.time || "--:--")}</div>${badge(b.status)}
      </div>
      <div class="route">📍 <b>${esc(b.from)}</b><br>🏁 <b>${esc(b.to)}</b></div>
      <div class="meta">
        👤 ${esc(b.name)} · ${esc(b.pax)} pax${bagText(b)}<br>
        🚗 ${esc(b.carModel || b.vehicle || "-")} ${b.plate ? "(" + esc(b.plate) + ")" : ""}<br>
        💰 My share: ${rm(b.payout)}<br>
        💵 Full fare: ${rm(b.price)} · ${b.paid ? '<span class="paid">Paid</span>' : '<span class="unpaid">Collect payment</span>'}
        ${b.notes ? `<br>📝 ${esc(b.notes)}` : ""}
      </div>
      <div class="actions">
        <a class="btn sm light" href="tel:${esc(b.phone)}">📞 Call</a>
        <a class="btn sm light" href="${waLink(b.phone)}" target="_blank">💬 WhatsApp</a>
        <a class="btn sm light" target="_blank" href="${maps + encodeURIComponent(b.status === "picked_up" ? b.to : b.from)}">🧭 Navigate</a>
        ${next ? `<button class="btn sm" data-job="${b.id}" data-next="${next}">Mark: ${STATUS[next]}</button>` : ""}
        ${["picked_up", "completed"].includes(b.status) && !b.paid ? `
          <button class="btn sm light" data-paid="${b.id}" data-method="Cash">Cash received</button>
          <button class="btn sm light" data-paid="${b.id}" data-method="Bank transfer">Transfer to me received</button>` : ""}
      </div>
    </div>`;
  }).join("") : `<div class="card empty">No jobs here.</div>`;
}

$("jobList").addEventListener("click", async (e) => {
  const t = e.target;
  try {
    if (t.dataset.job) {
      const data = { status: t.dataset.next, updatedAt: serverTimestamp() };
      if (t.dataset.next === "completed") data.completedAt = serverTimestamp();
      await updateDoc(doc(db, "bookings", t.dataset.job), data);
      const b = bookings.find((x) => x.id === t.dataset.job);
      if (b?.orderToken) {
        await updateDoc(doc(db, "orderCards", b.orderToken), { status: t.dataset.next, updatedAt: serverTimestamp() });
      }
    }
    if (t.dataset.paid) {
      const method = t.dataset.method;
      const b = bookings.find((x) => x.id === t.dataset.paid);
      if (!confirm(`Confirm: you received ${rm(b.price)} (${method === "Cash" ? "cash" : "transfer to your account"})?`)) return;
      await updateDoc(doc(db, "bookings", b.id), { paid: true, payMethod: method, paidTo: "driver", updatedAt: serverTimestamp() });
      if (b.orderToken) {
        await updateDoc(doc(db, "orderCards", b.orderToken), { paid: true, payMethod: method, updatedAt: serverTimestamp() });
      }
    }
  } catch (err) {
    alert("Update failed: " + err.message);
  }
});

// ----- Driver: earnings -----
$("earnMonth").value = todayStr().slice(0, 7);
$("earnMonth").addEventListener("change", renderEarnings);

function renderEarnings() {
  const list = bookings.filter((b) => b.status === "completed" && (b.date || "").startsWith($("earnMonth").value)).sort(byDateDesc);
  const ready = list.filter((b) => b.paid && splitOf(b));
  const debts = bookings.filter(debtOf);
  const net = sum(debts, (b) => debtOf(b).toDriver - debtOf(b).toDeena);

  $("earnStats").innerHTML = [
    ["Completed jobs", list.length],
    ["My share (paid jobs)", rm(sum(ready, (b) => splitOf(b).driver))],
    [net < 0 ? "I pay Deena (all dates)" : "Deena pays me (all dates)", rm(Math.abs(net))]
  ].map(([l, v]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join("");

  $("earnList").innerHTML = list.length ? list.map((b) => {
    const s = splitOf(b), d = debtOf(b), holder = holderOf(b);
    const result = !b.paid ? "Customer has not paid yet" : !s || !holder ? "Waiting for admin to complete the amount"
      : b.settled ? "✔ Settled" : d.toDriver ? "Deena pays me " + rm(d.toDriver) : "I pay Deena " + rm(d.toDeena);
    return `
    <div class="job">
      <div class="when">${esc(fmtDate(b.date))} · ${esc(b.time || "--:--")}</div>
      <div class="route">${esc(b.from)} → ${esc(b.to)}</div>
      <div class="meta">
        Full fare: ${rm(b.price)}<br>
        ${s ? `My share: <b>${rm(s.driver)}</b><br>Deena commission: ${rm(s.deena)}<br>` : ""}
        ${b.paid && holder ? `Paid to: ${holder === "driver" ? "me" : "Deena"}<br>` : ""}
        <b>${result}</b>
      </div>
    </div>`;
  }).join("") : `<div class="card empty">No completed jobs this month.</div>`;
}

// ----- Driver: job offers -----
function renderOffers() {
  const focus = location.hash.startsWith("#offer=") ? location.hash.slice(7) : "";
  const today = todayStr();
  // Hide old finished offers
  const list = offers.filter((o) => o.status === "open" || (o.date || "") >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  let html = "";
  if (focus && !list.some((o) => o.id === focus)) {
    html += `<div class="card empty" style="margin-bottom:14px">This job is no longer open.</div>`;
  }
  html += list.length ? `<div class="jobs">` + list.map((o) => {
    const asked = (o.requestedBy || []).includes(me.uid);
    let action;
    if (o.status === "open" && asked) {
      action = `<span class="badge s-confirmed">⏳ Requested – waiting for admin</span>
        <button class="btn sm light" data-withdraw="${o.id}">Withdraw</button>`;
    } else if (o.status === "open") {
      action = `<button class="btn" data-request="${o.id}">🙋 Request this job</button>`;
    } else if (o.driverId === me.uid) {
      action = `<span class="badge s-completed">✅ Approved – see My Jobs</span>`;
    } else if (o.status === "assigned") {
      action = `<span class="badge s-cancelled">Given to another driver</span>`;
    } else {
      action = `<span class="badge s-cancelled">Offer closed</span>`;
    }
    return `
    <div class="job" style="${o.id === focus ? "outline:3px solid var(--g500)" : ""}">
      <div class="when">${esc(fmtDate(o.date))} · ${esc(o.time || "--:--")}</div>
      <div class="route">📍 <b>${esc(o.pickupArea)}</b><br>🏁 <b>${esc(o.dropArea)}</b></div>
      <div class="meta">
        🚗 ${esc(o.vehicle || "Any")} · ${esc(o.pax)} pax${bagText(o)}<br>
        💰 <b>Payout: ${rm(o.payout)}</b>
        ${o.driverNote ? `<br>📝 ${esc(o.driverNote)}` : ""}
      </div>
      <div class="actions">${action}</div>
    </div>`;
  }).join("") + `</div>` : `<div class="card empty">No open jobs right now.</div>`;
  $("offerList").innerHTML = html;
}

$("offerList").addEventListener("click", async (e) => {
  const reqId = e.target.dataset.request;
  const wdId = e.target.dataset.withdraw;
  if (!reqId && !wdId) return;
  e.target.disabled = true;
  try {
    if (reqId) {
      await updateDoc(doc(db, "offers", reqId), { requestedBy: arrayUnion(me.uid) });
      alert("Request sent. Admin will choose a driver. If you get it, the job will appear in My Jobs.");
    } else {
      await updateDoc(doc(db, "offers", wdId), { requestedBy: arrayRemove(me.uid) });
    }
  } catch (err) {
    e.target.disabled = false;
    alert("Sorry, this job is no longer open.");
  }
});
