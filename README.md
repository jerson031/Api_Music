# Bandada · API

[![CI](https://github.com/jerson031/Api_Music/actions/workflows/ci.yml/badge.svg)](https://github.com/jerson031/Api_Music/actions/workflows/ci.yml)

API de Bandada (música en vivo cerca de ti): Node 22 · Express · MongoDB · Firebase Auth.

## Desarrollo
```
npm install
npm run dev     # necesita .env y src/config/serviceAccount.json (no se suben)
npm test        # no necesita secretos ni base de datos
```

## Despliegue
Render despliega `main` solo cuando CI pasa (spec 012).

## Entradas con Mercado Pago (spec 025)
Variables de entorno (en Render; nunca en el repo):

| Variable | Qué es |
|---|---|
| `MP_CLIENT_ID`, `MP_CLIENT_SECRET` | App «Marketplace» de Bandada en Mercado Pago Developers |
| `MP_WEBHOOK_SECRET` | Clave secreta de las notificaciones (Webhooks) de esa app |
| `MP_SANDBOX` | `true` (modo prueba, por defecto) o `false` |
| `PUBLIC_URL` | `https://api-music-d2r4.onrender.com` |
| `TOKEN_KEY` | 32 bytes en base64 para cifrar tokens y firmar QR: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |

En la app de Mercado Pago, la URL de redirección es `PUBLIC_URL/api/payments/mp/callback`.
Sin estas variables la API funciona igual y las rutas de pago responden `PAYMENTS_OFF`.
Cambiar `TOKEN_KEY` obliga a reconectar las cuentas de Mercado Pago.
