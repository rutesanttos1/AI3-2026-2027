// Fórmula de Haversine: distância ao longo da superfície da Terra (raio 6371 km).
// Usada em procurarSemelhantes (servidor.js) para comparar com o raio da categoria.
// Devolve a distância, em metros, entre duas localizações { lat, lng }
function distanciaEmMetros(a, b) {
  const R = 6371000;
  const rad = (g) => (g * Math.PI) / 180;

  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) *
    Math.cos(rad(b.lat)) *
    Math.sin(dLng / 2) ** 2;

  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

module.exports = { distanciaEmMetros };