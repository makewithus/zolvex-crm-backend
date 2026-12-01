import PDFDocument from 'pdfkit';
import * as settingsService from './settings.service';

const PAGE_WIDTH = 595.28;
const MARGIN = 50;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2; // 495.28

const formatCurrencyRs = (value: unknown): string =>
  `Rs. ${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const formatDateIN = (value: Date | string | null | undefined): string => {
  if (!value) return 'N/A';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'N/A';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export interface ReceiptDocumentInput {
  payment: {
    payment_number: string;
    amount: unknown;
    payment_method: string;
    payment_status: string;
    payment_date: Date | string;
    notes?: string | null;
    user?: { name?: string | null } | null;
    customer?: { name?: string | null; phone?: string | null } | null;
  };
  invoice: {
    invoice_number: string;
    issue_date?: Date | string | null;
    service_name?: string | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    billing_address?: string | null;
    final_amount: unknown;
    amount_paid: unknown;
    balance_due: unknown;
  };
}

/**
 * Generates a structured, A4 payment receipt PDF buffer using company settings
 * and dynamic vertical positioning so notes and multi-line fields never overflow.
 */
export const generateReceiptPdfBuffer = async ({
  payment,
  invoice,
}: ReceiptDocumentInput): Promise<Buffer> => {
  const settings = await settingsService.getAllSettings().catch(() => ({} as Record<string, string>));

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: MARGIN, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const companyName = settings.company_name || 'Zolvex Services';
    const supportEmail = settings.company_support_email || settings.company_email;
    const supportPhone = settings.company_support_phone || settings.company_phone;
    const footerNote = settings.invoice_footer_note || `Thank you for choosing ${companyName}.`;

    // Top accent bar
    doc.rect(0, 0, PAGE_WIDTH, 6).fill('#0f172a');

    // Header — Left: Company branding & tax/contact details
    let leftY = 34;
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#1e40af').text(companyName, MARGIN, leftY, {
      width: 265,
    });
    leftY = doc.y + 4;

    doc.font('Helvetica').fontSize(8.5).fillColor('#475569');
    if (settings.company_gstin) {
      doc.text(`GSTIN: ${settings.company_gstin}`, MARGIN, leftY, { width: 265 });
      leftY = doc.y + 2;
    }
    if (settings.company_address) {
      doc.text(settings.company_address, MARGIN, leftY, { width: 265 });
      leftY = doc.y + 2;
    }
    const contactParts: string[] = [];
    if (supportEmail) contactParts.push(supportEmail);
    if (supportPhone) contactParts.push(supportPhone);
    if (contactParts.length > 0) {
      doc.text(contactParts.join('  |  '), MARGIN, leftY, { width: 265 });
      leftY = doc.y + 2;
    }

    // Header — Right: Document title & receipt metadata
    const rightX = 335;
    const rightW = CONTENT_WIDTH - (rightX - MARGIN); // 210.28
    doc.font('Helvetica-Bold').fontSize(19).fillColor('#0f172a').text('PAYMENT RECEIPT', rightX, 34, {
      width: rightW,
      align: 'right',
    });

    let rightY = doc.y + 8;
    const metaRows: Array<[string, string, string?]> = [
      ['Receipt No:', payment.payment_number],
      ['Payment Date:', formatDateIN(payment.payment_date)],
      ['Status:', payment.payment_status, payment.payment_status === 'Completed' ? '#047857' : '#b45309'],
    ];
    for (const [label, val, valColor] of metaRows) {
      doc.font('Helvetica').fontSize(9).fillColor('#64748b').text(label, rightX, rightY, {
        width: 90,
        align: 'left',
      });
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(valColor || '#0f172a').text(val, rightX + 90, rightY, {
        width: rightW - 90,
        align: 'right',
      });
      rightY += 16;
    }

    let y = Math.max(leftY, rightY) + 14;
    doc.moveTo(MARGIN, y).lineTo(PAGE_WIDTH - MARGIN, y).strokeColor('#cbd5e1').lineWidth(1).stroke();
    y += 18;

    // Customer & Reference two-column block
    const colGap = 24;
    const leftColW = 235;
    const rightColX = MARGIN + leftColW + colGap;
    const rightColW = CONTENT_WIDTH - leftColW - colGap;

    let partyY = y;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('RECEIVED FROM', MARGIN, partyY);
    partyY += 14;
    const customerName = invoice.customer_name || payment.customer?.name || 'Customer';
    const customerPhone = invoice.customer_phone || payment.customer?.phone || 'N/A';
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(customerName, MARGIN, partyY, {
      width: leftColW,
    });
    partyY = doc.y + 3;
    doc.font('Helvetica').fontSize(9.5).fillColor('#334155').text(`Phone: ${customerPhone}`, MARGIN, partyY, {
      width: leftColW,
    });
    partyY = doc.y + 3;
    if (invoice.billing_address) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(invoice.billing_address, MARGIN, partyY, {
        width: leftColW,
      });
      partyY = doc.y + 3;
    }

    let refY = y;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('PAYMENT & INVOICE REFERENCE', rightColX, refY);
    refY += 14;
    const refRows: Array<[string, string]> = [
      ['Invoice Number', invoice.invoice_number],
      ['Payment Method', payment.payment_method],
    ];
    if (invoice.issue_date) {
      refRows.push(['Invoice Date', formatDateIN(invoice.issue_date)]);
    }
    if (payment.user?.name) {
      refRows.push(['Recorded By', payment.user.name]);
    }
    for (const [label, val] of refRows) {
      doc.font('Helvetica').fontSize(9).fillColor('#64748b').text(label, rightColX, refY, {
        width: 95,
      });
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a').text(val, rightColX + 95, refY, {
        width: rightColW - 95,
        align: 'right',
      });
      refY += 15;
    }

    y = Math.max(partyY, refY) + 18;

    // Highlight Banner — Amount Received
    const bannerH = 62;
    doc.roundedRect(MARGIN, y, CONTENT_WIDTH, bannerH, 4).fillAndStroke('#eff6ff', '#bfdbfe');
    doc.rect(MARGIN, y, 4, bannerH).fill('#1d4ed8');

    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#1e40af').text('AMOUNT RECEIVED', MARGIN + 18, y + 14);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#334155')
      .text(`Paid via ${payment.payment_method} against ${invoice.invoice_number}`, MARGIN + 18, y + 30, {
        width: 260,
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor('#0f172a')
      .text(formatCurrencyRs(payment.amount), MARGIN + 280, y + 19, {
        width: CONTENT_WIDTH - 296,
        align: 'right',
      });

    y += bannerH + 22;

    // Payment Line Table
    const tableHeaderH = 26;
    doc.rect(MARGIN, y, CONTENT_WIDTH, tableHeaderH).fillAndStroke('#f1f5f9', '#e2e8f0');
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#334155');
    doc.text('DESCRIPTION', MARGIN + 12, y + 9, { width: 240 });
    doc.text('INVOICE REF', MARGIN + 260, y + 9, { width: 105 });
    doc.text('AMOUNT RECEIVED', MARGIN + 365, y + 9, { width: CONTENT_WIDTH - 377, align: 'right' });
    y += tableHeaderH;

    const descriptionText = invoice.service_name ? `Payment for ${invoice.service_name}` : 'Invoice Payment';
    doc.font('Helvetica').fontSize(9.5);
    const descHeight = doc.heightOfString(descriptionText, { width: 240 });
    const rowH = Math.max(32, descHeight + 18);

    doc.rect(MARGIN, y, CONTENT_WIDTH, rowH).fillAndStroke('#ffffff', '#e2e8f0');
    doc.fillColor('#0f172a').font('Helvetica-Bold').text(descriptionText, MARGIN + 12, y + 10, { width: 240 });
    doc.font('Helvetica').fillColor('#334155').text(invoice.invoice_number, MARGIN + 260, y + 10, { width: 105 });
    doc
      .font('Helvetica-Bold')
      .fillColor('#0f172a')
      .text(formatCurrencyRs(payment.amount), MARGIN + 365, y + 10, {
        width: CONTENT_WIDTH - 377,
        align: 'right',
      });
    y += rowH;

    // Optional Payment Notes (dynamically sized)
    if (payment.notes && payment.notes.trim().length > 0) {
      y += 14;
      doc.font('Helvetica').fontSize(9);
      const notesH = doc.heightOfString(payment.notes.trim(), { width: CONTENT_WIDTH - 24 });
      const boxH = Math.max(40, notesH + 26);
      doc.roundedRect(MARGIN, y, CONTENT_WIDTH, boxH, 4).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('PAYMENT NOTES', MARGIN + 12, y + 9);
      doc.font('Helvetica').fontSize(9).fillColor('#334155').text(payment.notes.trim(), MARGIN + 12, y + 22, {
        width: CONTENT_WIDTH - 24,
      });
      y += boxH;
    }

    y += 20;

    // Invoice Summary Block (Right-aligned)
    const summaryW = 245;
    const summaryX = PAGE_WIDTH - MARGIN - summaryW;
    const balanceDue = Number(invoice.balance_due || 0);
    const isSettled = balanceDue <= 0;

    doc.roundedRect(summaryX, y, summaryW, 92, 4).fillAndStroke('#ffffff', '#e2e8f0');

    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text('Invoice Total', summaryX + 14, y + 14);
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor('#0f172a')
      .text(formatCurrencyRs(invoice.final_amount), summaryX + 120, y + 14, { width: 111, align: 'right' });

    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text('Total Paid to Date', summaryX + 14, y + 36);
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor('#0f172a')
      .text(formatCurrencyRs(invoice.amount_paid), summaryX + 120, y + 36, { width: 111, align: 'right' });

    // Bottom Highlight Row for Balance Due
    const balanceBg = isSettled ? '#ecfdf5' : '#fef2f2';
    const balanceFg = isSettled ? '#047857' : '#dc2626';
    doc.rect(summaryX + 1, y + 58, summaryW - 2, 33).fill(balanceBg);
    doc.moveTo(summaryX, y + 58).lineTo(summaryX + summaryW, y + 58).strokeColor('#e2e8f0').lineWidth(1).stroke();

    doc.font('Helvetica-Bold').fontSize(10).fillColor(balanceFg).text('Balance Due', summaryX + 14, y + 69);
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(balanceFg)
      .text(isSettled ? 'Rs. 0.00 (Paid)' : formatCurrencyRs(balanceDue), summaryX + 100, y + 69, {
        width: 131,
        align: 'right',
      });

    // Footer anchored safely at page bottom
    const footerY = 735;
    doc.moveTo(MARGIN, footerY).lineTo(PAGE_WIDTH - MARGIN, footerY).strokeColor('#e2e8f0').lineWidth(1).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#334155')
      .text(footerNote, MARGIN, footerY + 12, { width: CONTENT_WIDTH, align: 'center' });
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text('This is a computer-generated payment receipt and requires no signature.', MARGIN, footerY + 26, {
        width: CONTENT_WIDTH,
        align: 'center',
      });

    doc.end();
  });
};

