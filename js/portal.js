// Staff portal: login, bookings, drivers, invoices, reports
import { firebaseConfig, company, isConfigured } from "./firebase-config.js";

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
  getFirestore, collection, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, serverTimestamp, runTransaction
} = await import(FB + "firebase-firestore.js");

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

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

onAuthStateChanged(auth, async (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  me = null;

  if (!user) {
    $("appView").classList.add("hidden");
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
}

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
      <td>${esc(b.vehicle || "-")}<div class="small">${esc(b.plate || "")} · ${esc(b.pax || "")} pax</div></td>
      <td>${esc(b.driverName || "-")}</td>
      <td>${rm(b.price)}<div class="small ${b.paid ? "paid" : "unpaid"}">${b.paid ? "Paid" : "Unpaid"}</div></td>
      <td>${badge(b.status)}</td>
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
      <div class="field"><label>Assign driver</label><select id="fDriver">${drvOpts}</select></div>
      <div class="field"><label>Driver's car</label><input id="fCarInfo" disabled value="${esc(b.carModel ? b.carModel + " (" + b.plate + ")" : "-")}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Price (RM)</label><input type="number" step="0.01" min="0" id="fPrice" value="${esc(b.price)}"></div>
      <div class="field"><label>Status</label><select id="fStatus">${stOpts}</select></div>
    </div>
    <div class="row">
      <div class="field"><label>Payment</label>
        <select id="fPaid"><option value="0">Unpaid</option><option value="1" ${b.paid ? "selected" : ""}>Paid</option></select></div>
      <div class="field"><label>Payment method</label>
        <select id="fMethod">${["", "Cash", "Bank transfer", "DuitNow", "TNG"].map((m) =>
          `<option ${m === (b.payMethod || "") ? "selected" : ""}>${m}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label>Notes</label><textarea id="fNotes">${esc(b.notes)}</textarea></div>
    <div class="foot">
      ${isNew ? "" : `<button class="btn danger left" id="fDel">Delete</button>
        <a class="btn light" href="${waLink(b.phone)}" target="_blank" style="text-decoration:none;">💬 WhatsApp</a>
        <button class="btn light" id="fInv">🧾 Invoice</button>`}
      <button class="btn light" id="fCancel">Close</button>
      <button class="btn" id="fSave">Save</button>
    </div>`);

  $("fCancel").onclick = closeModal;

  // Picking a driver moves status to "assigned"
  $("fDriver").onchange = () => {
    const d = users.find((u) => u.id === $("fDriver").value);
    $("fCarInfo").value = d ? carLabel(d) : "-";
    if ($("fDriver").value && ["new", "confirmed"].includes($("fStatus").value)) $("fStatus").value = "assigned";
  };

  $("fSave").onclick = async () => {
    const drv = users.find((u) => u.id === $("fDriver").value);
    const data = {
      name: $("fName").value.trim(), phone: $("fPhone").value.trim(),
      from: $("fFrom").value.trim(), to: $("fTo").value.trim(),
      date: $("fDate").value, time: $("fTime").value,
      vehicle: $("fVehicle").value.trim(), pax: Number($("fPax").value) || 1,
      driverId: drv?.id || "", driverName: drv?.name || "",
      plate: drv?.plate || "", carModel: drv ? [drv.carColor, drv.carBrand, drv.carModel].filter(Boolean).join(" ") : "",
      price: Number($("fPrice").value) || 0, status: $("fStatus").value,
      paid: $("fPaid").value === "1", payMethod: $("fMethod").value,
      notes: $("fNotes").value.trim(), updatedAt: serverTimestamp()
    };
    if (!data.name || !data.phone || !data.from || !data.to || !data.date) {
      return showMsg($("fMsg"), "Please fill in all fields marked *.");
    }
    if (data.status === "completed" && b.status !== "completed") data.completedAt = serverTimestamp();
    try {
      if (isNew) {
        await addDoc(collection(db, "bookings"), { ...data, email: "", source: "admin", createdAt: serverTimestamp() });
      } else {
        await updateDoc(doc(db, "bookings", b.id), data);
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
  }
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
      <button class="btn light" id="uCancel">Close</button>
      <button class="btn" id="uSave">Save</button>
    </div>`);

  $("uCancel").onclick = closeModal;
  $("uSave").onclick = async () => {
    const data = {
      name: $("uName").value.trim(), phone: $("uPhone").value.trim(),
      role: $("uRole").value, active: $("uActive").value === "1",
      carCategory: $("uCat").value, carBrand: $("uBrand").value.trim(), carModel: $("uModel").value.trim(),
      seats: Number($("uSeats").value) || null, plate: $("uPlate").value.trim().toUpperCase(), carColor: $("uColor").value.trim()
    };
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

// ----- Reports -----
$("repYear").addEventListener("change", renderReports);

function renderReports() {
  if (me?.role !== "admin") return;
  // Year list from bookings
  const years = [...new Set(bookings.map((b) => (b.date || "").slice(0, 4)).filter(Boolean))];
  const thisYear = String(new Date().getFullYear());
  if (!years.includes(thisYear)) years.push(thisYear);
  years.sort().reverse();
  const picked = $("repYear").value || thisYear;
  $("repYear").innerHTML = years.map((y) => `<option ${y === picked ? "selected" : ""}>${y}</option>`).join("");

  const inYear = bookings.filter((b) => (b.date || "").startsWith(picked));
  const done = inYear.filter((b) => b.status === "completed");
  const revenue = done.reduce((s, b) => s + (Number(b.price) || 0), 0);
  const unpaid = done.filter((b) => !b.paid).reduce((s, b) => s + (Number(b.price) || 0), 0);
  const pending = inYear.filter((b) => !["completed", "cancelled"].includes(b.status)).length;

  $("repStats").innerHTML = [
    ["Total bookings", inYear.length],
    ["Completed jobs", done.length],
    ["Revenue (completed)", rm(revenue)],
    ["Unpaid amount", rm(unpaid)],
    ["Open bookings", pending]
  ].map(([l, v]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join("");

  // Revenue per month
  const months = Array.from({ length: 12 }, (_, i) => {
    const key = picked + "-" + String(i + 1).padStart(2, "0");
    const list = done.filter((b) => b.date.startsWith(key));
    return { label: new Date(key + "-01").toLocaleString("en", { month: "short" }), jobs: list.length,
      total: list.reduce((s, b) => s + (Number(b.price) || 0), 0) };
  });
  const max = Math.max(1, ...months.map((m) => m.total));
  $("repMonths").innerHTML = months.map((m) => `
    <div class="bar-row"><span>${m.label} <span class="small" style="color:var(--gr400)">(${m.jobs})</span></span>
      <div class="bar-track"><div class="bar-fill" style="width:${(m.total / max) * 100}%"></div></div>
      <span style="text-align:right">${rm(m.total)}</span></div>`).join("");

  // Jobs per driver
  const perDriver = {};
  done.forEach((b) => {
    const k = b.driverName || "Not assigned";
    perDriver[k] = perDriver[k] || { jobs: 0, total: 0 };
    perDriver[k].jobs++;
    perDriver[k].total += Number(b.price) || 0;
  });
  const rows = Object.entries(perDriver).sort((a, b) => b[1].total - a[1].total);
  $("repDrivers").innerHTML = rows.length ? rows.map(([n, r]) =>
    `<tr><td>${esc(n)}</td><td>${r.jobs}</td><td>${rm(r.total)}</td></tr>`).join("")
    : `<tr><td colspan="3" class="empty">No completed jobs this year.</td></tr>`;
}

// Export bookings of selected year as CSV (opens in Excel)
$("csvBtn").addEventListener("click", () => {
  const y = $("repYear").value;
  const cols = ["invoiceNo", "date", "time", "name", "phone", "from", "to", "vehicle", "plate", "pax", "driverName", "price", "paid", "payMethod", "status", "notes"];
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.join(",")].concat(
    bookings.filter((b) => (b.date || "").startsWith(y)).map((b) => cols.map((c) => cell(b[c])).join(",")));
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
  buildTabs([["myjobs", "🚗 My Jobs"]]);
  const q = query(collection(db, "bookings"), where("driverId", "==", me.uid));
  unsubs.push(onSnapshot(q, (s) => {
    bookings = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderJobs();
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
        👤 ${esc(b.name)} · ${esc(b.pax)} pax<br>
        🚗 ${esc(b.carModel || b.vehicle || "-")} ${b.plate ? "(" + esc(b.plate) + ")" : ""}<br>
        💵 ${rm(b.price)} · ${b.paid ? '<span class="paid">Paid</span>' : '<span class="unpaid">Collect payment</span>'}
        ${b.notes ? `<br>📝 ${esc(b.notes)}` : ""}
      </div>
      <div class="actions">
        <a class="btn sm light" href="tel:${esc(b.phone)}">📞 Call</a>
        <a class="btn sm light" href="${waLink(b.phone)}" target="_blank">💬 WhatsApp</a>
        <a class="btn sm light" target="_blank" href="${maps + encodeURIComponent(b.status === "picked_up" ? b.to : b.from)}">🧭 Navigate</a>
        ${next ? `<button class="btn sm" data-job="${b.id}" data-next="${next}">Mark: ${STATUS[next]}</button>` : ""}
        ${b.status === "picked_up" && !b.paid ? `<button class="btn sm light" data-cash="${b.id}">Cash received</button>` : ""}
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
    }
    if (t.dataset.cash) {
      await updateDoc(doc(db, "bookings", t.dataset.cash), { paid: true, payMethod: "Cash", updatedAt: serverTimestamp() });
    }
  } catch (err) {
    alert("Update failed: " + err.message);
  }
});
