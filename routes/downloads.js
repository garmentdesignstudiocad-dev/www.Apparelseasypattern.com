const router=require('express').Router(),Order=require('../models/mongo/Order'),delivery=require('../services/digitalDeliveryService'),{logError}=require('../services/safeLog');
router.get('/downloads/:token/:asset?',async(req,res,next)=>{
  try{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
    if(!/^[a-f0-9]{64}$/.test(req.params.token))return res.sendStatus(404);
    const row=await Order.findOne({download_token:req.params.token,payment_status:'paid',payment_verified_at:{$ne:null},order_status:{$ne:'cancelled'},download_expires_at:{$gt:new Date()}}).select('+download_assets').lean();
    if(row && !req.session?.customerId)return res.redirect(303,'/account/login');
    if(row && req.session?.customerId && String(row.account_customer_id || row.customer_id)!==String(req.session.customerId))return res.sendStatus(404);
    if(!row)return res.status(404).send('Download access is unavailable or expired. Visit your account to renew digital access.');
    let secService = null;
    try { secService = require('../services/digitalSecurityService'); } catch {}
    const logCustomerId = req.session?.customerId || row.account_customer_id || row.customer_id || null;
    if(req.params.asset===undefined){
      if (secService) await secService.logAccess({ orderId: row._id, customerId: logCustomerId, accessType: 'download_list', assetName: 'Downloads portal viewed', req });
      return res.render('downloads',{assets:row.download_assets,token:req.params.token,expires:row.download_expires_at});
    }
    if(!/^\d+$/.test(req.params.asset))return res.sendStatus(404);
    const assetIndex = Number(req.params.asset);
    const asset=row.download_assets?.[assetIndex];if(!asset)return res.sendStatus(404);
    const file=await delivery.filePath(asset.file);if(!file)return res.status(503).send('This file is temporarily unavailable. Contact the studio.');
    const path=require('node:path');
    const ext=path.extname(file);
    const original=path.win32.basename(path.basename(asset.name || 'pattern')).replace(/[\x00-\x1f\x7f]/g,'');
    const downloadName=(original || 'pattern')+(original.toLowerCase().endsWith(ext.toLowerCase())?'':ext);
    if (secService) await secService.logAccess({ orderId: row._id, customerId: logCustomerId, assetIndex, assetName: downloadName, accessType: 'file_download', req });
    if(asset.watermark_pdf===true && require('path').extname(file).toLowerCase()==='.pdf'){
      try{
        const secSettings = secService ? await secService.getSettings() : { customer_watermark_enabled: true };
        const customerLabel = secSettings.customer_watermark_enabled !== false
          ? (row.customer_snapshot?.name || ('ID-' + String(logCustomerId || '').slice(-6)))
          : '';
        const bytes=await require('../services/pdfWatermark').copy(file,row._id,{ customerLabel });
        return res.type('application/pdf').attachment(downloadName).send(bytes);
      }
      catch(error){logError('PDF watermarking failed:',error);return res.status(503).send('The protected document is temporarily unavailable. Contact us with your order reference.');}
    }
    res.download(file,downloadName,error=>{if(error && !res.headersSent)next(error);});
  }catch(error){next(error);}
});
module.exports=router;
