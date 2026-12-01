'use strict';
// Display only: inputs remain rupees; callers retain responsibility for paise conversion.
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const number = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function formatCurrency(value) { return inr.format(Number(value || 0)); }
function formatINRText(value) { return 'INR ' + number.format(Number(value || 0)); }
module.exports = { formatCurrency, formatINRText };
