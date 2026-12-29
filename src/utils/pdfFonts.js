import regularFontUrl from '../assets/fonts/NotoSans-Regular.ttf';
import boldFontUrl from '../assets/fonts/NotoSans-Bold.ttf';

const fonts = [
  { url: regularFontUrl, file: 'NotoSans-Regular.ttf', style: 'normal' },
  { url: boldFontUrl, file: 'NotoSans-Bold.ttf', style: 'bold' },
];
let fontPromise;

export async function registerNotoSansPdfFonts(pdf) {
  if (!fontPromise) {
    fontPromise = Promise.all(fonts.map(async ({ url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load the PDF fonts.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      return btoa(binary);
    })).catch(error => {
      fontPromise = undefined;
      throw error;
    });
  }
  const data = await fontPromise;
  fonts.forEach(({ file, style }, index) => {
    pdf.addFileToVFS(file, data[index]);
    pdf.addFont(file, 'NotoSans', style);
  });
}
