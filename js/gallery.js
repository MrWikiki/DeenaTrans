// Fleet photos by category. To change a photo: put it in the images folder and edit the name here
const fleet = [
  ["Budget", "a.jpeg"], ["Sedan", "b.jpeg"], ["Executive Sedan", "c.jpeg"], ["Premium Sedan", "d.jpeg"],
  ["MPV", "f.jpeg"], ["Executive MPV", "g.jpeg"], ["Premium MPV", "h.jpeg"], ["Van", "i.jpeg"]
];

const fleetGrid = document.getElementById("fleet-grid");

fleet.forEach(([name, file]) => {
  const fig = document.createElement("figure");
  const img = document.createElement("img");
  img.src = "images/" + file;
  img.alt = name + " vehicle";
  img.loading = "lazy";
  const cap = document.createElement("figcaption");
  cap.textContent = name;
  fig.append(img, cap);
  fleetGrid.appendChild(fig);
});
