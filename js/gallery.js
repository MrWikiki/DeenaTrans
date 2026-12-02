// Gallery images (local files, no GitHub API limit)
// To add a photo: put it in the images folder and add its name here
const galleryImages = [
  "a.jpeg", "b.jpeg", "c.jpeg", "d.jpeg", "e.jpeg", "f.jpeg",
  "g.jpeg", "h.jpeg", "i.jpeg", "j.jpeg", "k.jpeg"
];

const carousel = document.getElementById("image-carousel");

galleryImages.forEach(name => {
  const img = document.createElement("img");
  img.src = "images/" + name;
  img.alt = "Deena Trans vehicle";
  img.loading = "lazy";
  carousel.appendChild(img);
});

// Auto-scroll, back to start at the end
setInterval(() => {
  const end = carousel.scrollWidth - carousel.clientWidth;
  if (carousel.scrollLeft >= end - 5) {
    carousel.scrollTo({ left: 0, behavior: "smooth" });
  } else {
    carousel.scrollBy({ left: 150, behavior: "smooth" });
  }
}, 2500);
