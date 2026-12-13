const waterTestLabels = {
  freeChlorine: 'Free Chlorine (ppm)',
  totalChlorine: 'Total Chlorine (ppm)',
  pH: 'pH',
  totalAlkalinity: 'Total Alkalinity (ppm)',
  calciumHardness: 'Calcium Hardness (ppm)',
  cyanuricAcid: 'Cyanuric Acid (ppm)',
  salt: 'Salt (ppm)',
  waterTemperature: 'Water Temperature (°F)',
};

const present = value => value !== null && value !== undefined && String(value).trim() !== '';

export function waterReadingRows(water = {}) {
  return Object.entries(waterTestLabels).flatMap(([key, label]) => {
    const result = water.readings?.[key];
    return result?.applicability !== 'N/A' && present(result?.reading) ? [[label, result.reading]] : [];
  });
}

