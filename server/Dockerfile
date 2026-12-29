# Coolify (dev and prod): base directory /server and Dockerfile location
# /Dockerfile. Coolify resolves that path relative to the base directory, so
# /server plus /server/Dockerfile looks for server/server/Dockerfile. Mirror
# the pair the production resource already uses. Port 3005. Health check
# GET /api/health.
# Leave the start command empty so this image's CMD runs. `npm start`
# (scripts/render-start.js) applies Prisma migrations and then listens.
# Do not point the health check at /api/health/deep — that query keeps Neon awake.
# 1. השתמש באימג' רשמי וקל משקל של Node.js
FROM node:24.22.1-alpine

# 2. התקנת תלויות מערכת ש-Prisma צריכה בשביל לרוץ על Alpine (כמו openssl)
# curl: health check. su-exec: drops root in the CMD below.
RUN apk add --no-cache openssl curl su-exec

# 3. הגדרת תיקיית העבודה בקונטיינר
WORKDIR /app

# 4. העתקת קבצי החבילה קודם כל (לניצול Cache של Docker)
COPY package*.json .npmrc ./

# 5. התקנת התלויות (כולל devDependencies כדי שנוכל להשתמש ב-CLI של Prisma בבנייה)
# npm ci: בדיוק הגרסאות שב-package-lock.json, אלה שנבדקו ב-CI
RUN npm ci --include=dev

# 6. העתקת תיקיית ה-prisma (שם נמצא ה-schema.prisma)
COPY prisma ./prisma/

# 7. הרצת ה-generate של Prisma כדי לייצר את ה-Client המעודכן
RUN npx prisma generate

# 8. העתקת שאר קוד המקור של ה-Backend לקונטיינר
COPY . .

# 9. חשיפת הפורט שבו השרת משתמש (פורט 3005)
EXPOSE 3005

# 10. Migrations then listen. npm start is scripts/render-start.js, which runs
# `prisma migrate deploy` and refuses to boot if it fails (same as production).
# PORT defaults to 3005; Coolify may inject PORT — the health check follows it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD sh -c 'curl -fsS "http://127.0.0.1:${PORT:-3005}/api/health" || exit 1'

# The app runs as the unprivileged "node" user. The container still starts as root for one step:
# an uploads volume mounted from the host is usually root-owned and the app has to write to it.
# exec keeps signals working, so SIGTERM still reaches the graceful shutdown.
CMD ["sh", "-c", "mkdir -p uploads && chown -R node:node uploads && exec su-exec node npm start"]
