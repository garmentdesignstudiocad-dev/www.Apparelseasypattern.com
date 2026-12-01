const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ejs=require('ejs');
const {formatCurrency,formatINRText}=require('../services/currency');
for(const [n,want] of [[199,'₹199.00'],[299,'₹299.00'],[399,'₹399.00'],[1299,'₹1,299.00'],[12499,'₹12,499.00'],[1234567.89,'₹12,34,567.89']]){assert.equal(formatCurrency(n),want);assert.equal(typeof n,'number');}
assert.equal(formatINRText(1234567.89),'INR 12,34,567.89');
const product=fs.readFileSync(path.join(__dirname,'../views/product.ejs'),'utf8');
const price=product.match(/<span class="ref-price-main">([\s\S]*?)<\/span>/)[1];
for(const n of [199,299,399,1299,1234567])assert.equal(ejs.render(price,{basePrice:n}),'₹'+n.toLocaleString('en-IN'));
assert.equal(ejs.render(price,{basePrice:0}),'Price not configured');
let count=0;function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else if(file.endsWith('.ejs')){const source=fs.readFileSync(file,'utf8');assert.ok(!source.includes('\uFFFD'),file+' invalid UTF-8');ejs.compile(source,{filename:file});count++;}}}walk(path.join(__dirname,'../views'));
(async()=>{const {createService}=require('../services/webinarPaymentService');let called=false;const service=createService({RegistrationModel:{findById:async()=>({currency:'USD',amount_paise:19900,payment_status:'Pending'})},gateway:{orders:{create:async()=>{called=true;}}}});await assert.rejects(service.order('fixture'),/Only INR/);assert.equal(called,false);console.log('PASS: INR values, Indian grouping, actual product EJS, unconfigured price, non-INR order blocked; '+count+' EJS templates compiled.');})().catch(e=>{console.error(e);process.exitCode=1;});
