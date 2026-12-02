// Firebase settings
// Copy these values from Firebase Console > Project settings > Your apps > Web app
export const firebaseConfig = {
  apiKey: "AIzaSyADZYITaxgKhZ5_rvcSVD0sIl7HveDBQds",
  authDomain: "deena-6a688.firebaseapp.com",
  projectId: "deena-6a688",
  storageBucket: "deena-6a688.firebasestorage.app",
  messagingSenderId: "143853537894",
  appId: "1:143853537894:web:ea71a9429929e9b07b3ba7"
};

// Company details used on invoices
export const company = {
  name: "Deena Trans Services",
  email: "info.deena@dtserve.my",
  phone: "+60 11-5715 2406",
  website: "dtserve.my"
};

// True when the config above has been filled in
export const isConfigured = !firebaseConfig.apiKey.startsWith("PASTE");
