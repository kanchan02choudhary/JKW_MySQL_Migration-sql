const PDFDocument = require('pdfkit');
const { LABELS } = require('./orderStatus');

const money = (n) => `Rs. ${Number(n).toFixed(2)}`;

function streamInvoice(order, res) {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="invoice-${order.orderNumber}.pdf"`);
  doc.pipe(res);
  doc.rect(0, 0, doc.page.width, 90).fill('#1A1A70');
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(24).text('JKW Textiles', 50, 28);
  doc.font('Helvetica').fontSize(9).text('Plot No. X-66A, Shyam Market, Near Mansarovar Flyover, New Sanganer Road, Jaipur 302029', 50, 60);
  if (process.env.BUSINESS_GSTIN) doc.text(`GSTIN: ${process.env.BUSINESS_GSTIN}`, 50, 73);
  doc.fillColor('#222').font('Helvetica-Bold').fontSize(16).text('Order Invoice', 50, 115);
  doc.font('Helvetica').fontSize(10).moveDown(0.5)
    .text(`Order: ${order.orderNumber}`).text(`Date: ${order.createdAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}`)
    .text(`Order status: ${LABELS[order.status]}`).text(`Payment: ${order.paymentStatus}${order.razorpayPaymentId ? ` (${order.razorpayPaymentId})` : ''}`);
  doc.moveDown().font('Helvetica-Bold').text('Bill / Ship to').font('Helvetica')
    .text(order.customerName).text(order.address).text(`${order.city}, ${order.state} - ${order.pincode}`).text(`${order.customerPhone} | ${order.customerEmail}`);
  doc.moveDown(2).font('Helvetica-Bold').text('Item');
  for (const i of order.items) {
    doc.font('Helvetica').text(`${i.productName}${i.colour ? ` - ${i.colour}` : ''}`).text(`${i.quantity} ${i.unit} x ${money(i.unitPrice)} = ${money(i.lineTotal)}`);
  }
  doc.moveDown().text(`Subtotal: ${money(order.subtotal)}`, { align: 'right' }).text(`Delivery: ${money(order.deliveryCharge)}`, { align: 'right' })
    .font('Helvetica-Bold').fontSize(13).text(`Total: ${money(order.total)}`, { align: 'right' });
  doc.end();
}

module.exports = { streamInvoice };
