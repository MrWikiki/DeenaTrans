// Suggest a vehicle from passengers and luggage.
// Luggage space is counted in medium bags: 1 large = 2 medium
const CAR_BAGS = "1 large + 1 medium, or 3 medium";
const MPV_BAGS = "2 large + 2 medium, or similar";

// pax = comfortable passengers, space = luggage space, paxNoBags = seats when there is no luggage
// Change the limits here
const VEHICLES = [
  { name: "Budget", pax: 3, space: 2, bags: "2 medium or 1 large" },
  { name: "Sedan", pax: 3, space: 3, bags: CAR_BAGS },
  { name: "MPV", pax: 4, paxNoBags: 6, space: 6, bags: MPV_BAGS, mpv: true },
  { name: "Executive Sedan", pax: 3, space: 3, bags: CAR_BAGS },
  { name: "Executive MPV", pax: 4, paxNoBags: 6, space: 6, bags: MPV_BAGS, mpv: true },
  { name: "Premium Sedan", pax: 3, space: 3, bags: CAR_BAGS },
  { name: "Premium MPV", pax: 4, paxNoBags: 6, space: 6, bags: MPV_BAGS, mpv: true },
  { name: "Van", pax: 8, space: 12, bags: "6 large, or similar" }
];

// Returns { list, confirm }. First item in the list is the suggestion. Empty list = nothing fits.
function suggestVehicles(pax, medium, large) {
  const space = medium + large * 2;
  const maxPax = (v) => (space === 0 && v.paxNoBags) || v.pax;
  const fits = VEHICLES.filter((v) => maxPax(v) >= pax && v.space >= space);
  const smaller = fits.filter((v) => v.name !== "Van");

  // A little over the MPV limit: still suggest MPV, staff will confirm
  const confirm = !smaller.length && ((pax <= 4 && space <= 8) || (pax === 5 && space <= 2));
  if (confirm) return { list: [...VEHICLES.filter((v) => v.mpv), ...fits], confirm };

  // Van is the last choice. Hide it when a small group fits in a smaller vehicle
  return { list: smaller.length && pax <= 4 ? smaller : fits, confirm };
}

function vehicleNote(v, medium, large, confirm) {
  if (v.mpv && confirm) return "We will confirm your luggage space on WhatsApp.";
  if (v.mpv && medium + large === 0) return "Comfortable for 6 pax without luggage, or 4 pax with luggage.";
  return "Comfortable for " + v.pax + " pax. Luggage: " + v.bags + "."
    + (v.mpv ? " Back seats are folded for your bags." : "");
}
