// Save public booking form to Firestore so it shows in the staff portal
import { firebaseConfig, isConfigured } from "./firebase-config.js";

if (isConfigured) {
  const { initializeApp } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js");
  const { getFirestore, collection, addDoc, serverTimestamp } =
    await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");

  const db = getFirestore(initializeApp(firebaseConfig));

  window.saveBooking = (data) => {
    addDoc(collection(db, "bookings"), {
      name: data.name || "",
      phone: data.phone || "",
      email: data.email || "",
      from: data.from || "",
      to: data.to || "",
      date: data.date || "",
      time: data.time || "",
      vehicle: data.vehicle || "",
      pax: data.pax || 1,
      bagsM: data.bagsM || 0,
      bagsL: data.bagsL || 0,
      notes: data.notes || "",
      source: data.source || "web",
      status: "new",
      price: 0,
      paid: false,
      driverId: "",
      driverName: "",
      plate: "",
      createdAt: serverTimestamp()
    }).catch(err => console.error("Booking not saved:", err));
  };
}
