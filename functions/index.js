// Backend for driver passwords. Only a server can change another user's password.
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { randomInt } = require("crypto");

initializeApp();
const options = { region: "asia-southeast1", maxInstances: 2 };

// No 0/O or 1/I, so it is easy to read on WhatsApp
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const tempPassword = () => "DT-" + Array.from({ length: 8 }, () => CHARS[randomInt(CHARS.length)]).join("");

// Get the profile of the logged in user
async function callerProfile(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Please log in first.");
  const snap = await getFirestore().doc("users/" + request.auth.uid).get();
  const profile = snap.data();
  if (!profile || profile.active === false) throw new HttpsError("permission-denied", "No access.");
  return profile;
}

// Admin: give a driver a new temporary password
exports.resetDriverPassword = onCall(options, async (request) => {
  const caller = await callerProfile(request);
  if (caller.role !== "admin") throw new HttpsError("permission-denied", "Admin only.");

  const uid = request.data?.uid;
  if (typeof uid !== "string" || !uid || uid.includes("/")) throw new HttpsError("invalid-argument", "Driver is missing.");

  const ref = getFirestore().doc("users/" + uid);
  const target = (await ref.get()).data();
  if (!target || target.role !== "driver") throw new HttpsError("permission-denied", "Only driver passwords can be reset.");

  // Lock the account first, then change the password
  await ref.update({
    mustChangePassword: true,
    passwordResetAt: FieldValue.serverTimestamp(),
    passwordResetBy: request.auth.uid
  });
  const password = tempPassword();
  await getAuth().updateUser(uid, { password });
  await getAuth().revokeRefreshTokens(uid); // log out old devices
  return { password };
});

// Driver: replace the temporary password with own password
exports.setOwnPassword = onCall(options, async (request) => {
  const caller = await callerProfile(request);
  if (caller.mustChangePassword !== true) throw new HttpsError("failed-precondition", "Password change is not required.");

  // A login from before the reset must not be able to set the new password
  const resetAt = caller.passwordResetAt?.seconds || 0;
  if ((request.auth.token.auth_time || 0) < resetAt) throw new HttpsError("unauthenticated", "Please log in again.");

  const password = request.data?.password;
  if (typeof password !== "string" || password.length < 8 || password.length > 100) {
    throw new HttpsError("invalid-argument", "Password must be 8 to 100 characters.");
  }
  if (password.toUpperCase().startsWith("DT-")) {
    throw new HttpsError("invalid-argument", "Please do not use the temporary password.");
  }

  await getAuth().updateUser(request.auth.uid, { password });
  await getFirestore().doc("users/" + request.auth.uid).update({ mustChangePassword: false });
  return { ok: true };
});
