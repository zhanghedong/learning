const wechatContact = document.getElementById('wechat-contact');
const wechatCode = new Image();
wechatCode.className = 'contact-qr';
wechatCode.alt = '竹简微信联系二维码';

wechatCode.addEventListener('load', () => {
  wechatContact.append(wechatCode);
  wechatContact.hidden = false;
}, { once: true });

// Check for the latest image when the page opens, including when it has been removed.
wechatCode.src = `assets/wechat-support-qr.jpg?v=${Date.now()}`;
