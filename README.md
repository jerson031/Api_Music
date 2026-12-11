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
