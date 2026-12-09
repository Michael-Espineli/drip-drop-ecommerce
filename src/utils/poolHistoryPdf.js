import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import boldFontUrl from '../assets/fonts/NotoSans-Bold.ttf';

async function registerPoolNameFont(pdf) {
    const response = await fetch(boldFontUrl);
    if (!response.ok) throw new Error('Could not load the PDF font.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    }
    pdf.addFileToVFS('NotoSans-Bold.ttf', btoa(binary));
    pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
}

export async function createPoolHistoryPdf({ url, label }) {
    const pdf = new jsPDF({ unit: 'pt', format: 'letter', compress: true, putOnlyUsedFonts: true });
    const width = pdf.internal.pageSize.getWidth();
    const center = width / 2;
    pdf.setProperties({ title: 'Pool Service History QR Code', author: 'Drip Drop' });

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(18);
    pdf.setTextColor('#0f172a');
    pdf.text('Pool Service History', center, 120, { align: 'center' });

    await registerPoolNameFont(pdf);
    pdf.setFont('NotoSans', 'bold');
    pdf.setFontSize(30);
    const labelLines = pdf.splitTextToSize(label, width - 104);
    pdf.text(labelLines, center, 163, { align: 'center' });
    const instructionY = 163 + labelLines.length * 35;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(14);
    pdf.setTextColor('#334155');
    pdf.text('Scan for recent water readings and chemical dosages.', center, instructionY, { align: 'center' });

    const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
    const quietZone = 4;
    const moduleSize = Math.floor(306 / (modules.size + 2 * quietZone));
    const qrSize = moduleSize * (modules.size + 2 * quietZone);
    const qrLeft = center - qrSize / 2;
    const qrTop = instructionY + 27;
    pdf.setFillColor('#000000');
    for (let row = 0; row < modules.size; row += 1) {
        for (let column = 0; column < modules.size; column += 1) {
            if (modules.get(row, column)) {
                pdf.rect(qrLeft + (quietZone + column) * moduleSize,
                    qrTop + (quietZone + row) * moduleSize, moduleSize, moduleSize, 'F');
            }
        }
    }
    pdf.link(qrLeft, qrTop, qrSize, qrSize, { url });

    const linkY = qrTop + qrSize + 25;
    pdf.setFontSize(10);
    pdf.setTextColor('#1e40af');
    const urlLines = pdf.splitTextToSize(url, width - 104);
    urlLines.forEach((line, index) => {
        const lineY = linkY + index * 14;
        const lineWidth = pdf.getTextWidth(line);
        pdf.text(line, center, lineY, { align: 'center' });
        pdf.link(center - lineWidth / 2, lineY - 10, lineWidth, 14, { url });
    });
    return pdf;
}
