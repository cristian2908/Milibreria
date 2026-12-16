import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

// Copia OpenCV.js a <salida>/vendor/ para servirlo desde el mismo dominio (recorte automático).
function copyOpenCV(outDir) {
  return {
    name: 'copiar-opencv',
    apply: 'build',
    closeBundle() {
      try {
        const src = createRequire(import.meta.url).resolve('@techstark/opencv-js/dist/opencv.js');
        mkdirSync(`${outDir}/vendor`, { recursive: true });
        copyFileSync(src, `${outDir}/vendor/opencv.js`);
      } catch (e) {
        console.warn('No se copió OpenCV.js (se usará jsDelivr):', e.message);
      }
    },
  };
}

// `npm run build:app`   → dist-app/: la app completa con inicio de sesión (la sirve api/server.js en /)
// `npm run build`       → dist/ para servir con Nginx en /estanteria/ (junto a la app vieja)
// `npm run build:demo`  → un solo index.html autocontenido (vista previa en Claude)
const SALIDAS = { demo: 'dist-demo', app: 'dist-app' };

export default defineConfig(({ mode }) => {
  const outDir = SALIDAS[mode] || 'dist';
  return {
    base: mode === 'demo' ? './' : mode === 'app' ? '/' : '/estanteria/',
    plugins: [react(), ...(mode === 'demo' ? [viteSingleFile()] : [copyOpenCV(outDir)])],
    // la app completa siempre usa la API del servidor
    define: mode === 'app' ? { 'import.meta.env.VITE_SOURCE': JSON.stringify('api') } : {},
    build: { outDir },
    server: { proxy: { '/api': 'http://localhost:3000', '/portadas': 'http://localhost:3000' } },
  };
});
