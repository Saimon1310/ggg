// Vercel Serverless Function: POST /api/booking
// Secrets are read on the server, never placed in public HTML.
const APARTMENTS = {
  '1': { title: 'Студия в самом центре', maxGuests: 4 },
  '2': { title: 'Современная студия (район аэропорта)', maxGuests: 4 },
  '3': { title: 'Апартаменты в новостройке', maxGuests: 4 },
};

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function clean(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}
function json(res, code, body) {
  return res.status(code).setHeader('Cache-Control', 'no-store').json(body);
}

module.exports = async function booking(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { message: 'Метод не поддерживается.' });
  }
  const expectedHost = process.env.BOOKING_ALLOWED_ORIGIN;
  if (expectedHost && req.headers.origin && req.headers.origin !== expectedHost) {
    return json(res, 403, { message: 'Недопустимый источник заявки.' });
  }
  if (Number(req.headers['content-length'] || 0) > 10000) {
    return json(res, 413, { message: 'Слишком большой запрос.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (clean(body.website, 100)) return json(res, 200, { message: 'Спасибо.' }); // honeypot

  const property = APARTMENTS[String(body.apartmentId || '')];
  const name = clean(body.name, 80);
  const phone = clean(body.phone, 30);
  const checkin = clean(body.checkin, 10);
  const checkout = clean(body.checkout, 10);
  const guests = Number(body.guests);
  const note = clean(body.note, 500);
  const consent = body.consent === 'on' || body.consent === true || body.consent === 'true';

  if (!property || !consent || name.length < 2 || !/^[\d+()\s\-]{7,30}$/.test(phone) ||
      !Number.isInteger(guests) || guests < 1 || guests > property.maxGuests ||
      !validDate(checkin) || !validDate(checkout) || checkout <= checkin) {
    return json(res, 400, { message: 'Проверьте данные заявки и согласие.' });
  }
  const today = new Date().toISOString().slice(0, 10);
  if (checkin < today) return json(res, 400, { message: 'Дата заезда уже прошла.' });
  const nights = Math.round((Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / 86400000);
  if (nights > 180) return json(res, 400, { message: 'Уточните срок проживания по телефону.' });

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error('Telegram environment variables are missing');
    return json(res, 503, { message: 'Приём заявок временно недоступен. Позвоните по телефону на сайте.' });
  }
  const message = [
    '🏠 Пункт Б — новая заявка',
    `Квартира: ${property.title}`,
    `Имя: ${name}`,
    `Телефон: ${phone}`,
    `Заезд: ${checkin}`,
    `Выезд: ${checkout}`,
    `Ночей: ${nights}`,
    `Гостей: ${guests}`,
    `Комментарий: ${note || '—'}`,
    'Статус: заявка, бронь ещё не подтверждена',
  ].join('\n');

  try {
    const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message }),
      signal: AbortSignal.timeout(9000),
    });
    const tgBody = await tg.json().catch(() => ({}));
    if (!tg.ok || !tgBody.ok) {
      console.error('Telegram delivery failed', tg.status, tgBody.error_code || '');
      return json(res, 502, { message: 'Не удалось отправить заявку. Пожалуйста, позвоните нам.' });
    }
  } catch (error) {
    console.error('Telegram transport error', error?.name);
    return json(res, 502, { message: 'Сервис заявок временно недоступен. Пожалуйста, позвоните нам.' });
  }

  // Optional duplicate notification by Resend (configure on Vercel to enable).
  const emailApiKey = process.env.RESEND_API_KEY;
  const emailFrom = process.env.BOOKING_EMAIL_FROM;
  const emailTo = process.env.BOOKING_EMAIL_TO;
  if (emailApiKey && emailFrom && emailTo) {
    try {
      const mail = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: `Bearer ${emailApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: emailFrom, to: [emailTo], subject: 'Пункт Б — новая заявка на бронирование',
          text: message,
        }),
        signal: AbortSignal.timeout(9000),
      });
      if (!mail.ok) console.error('Email notification failed', mail.status);
    } catch (error) { console.error('Email transport error', error?.name); }
  } else {
    console.info('Email notification not configured; Telegram delivered');
  }
  return json(res, 200, { message: 'Заявка принята. Бронирование ожидает подтверждения.' });
};
