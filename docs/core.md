# Usar el motor de VideoGen desde código

La CLI y el estudio editan con el mismo motor. Su entrada pública es `src/lib/videogen.ts`. Funciona en Node 22 sin Next.js, React ni Tauri. En la siguiente fase del proyecto se publicará como el paquete `@videogen/core`. Mientras tanto, se usa desde una copia del repositorio con `tsx`.

Guarda este ejemplo como `scripts/mi-montaje.ts`. El código va dentro de una función `async`, porque el repositorio no admite `await` fuera de una función.

```typescript
import { VideoGen } from "@/lib/videogen";

async function main() {
  const editor = new VideoGen({ storageDir: "./storage", resourcesDir: "." });

  const project = editor.createProject({ title: "Mi vídeo", format: "vertical" });
  await project.import("entrevista.mp4", { place: true });
  await project.removeSilences();
  await project.addCaptions();

  const video = await project.export("resultado.mp4", { quality: "draft" });
  console.log(video.path);
}

main();
```

Ejecútalo desde la raíz del repositorio. Las rutas relativas, como `./storage` y `entrevista.mp4`, se leen desde la carpeta donde lanzas el comando.

```powershell
npx tsx scripts/mi-montaje.ts
```

Si el script está en otra carpeta, indica el `tsconfig.json` del repositorio para que funcione `@/lib/videogen`. En ese caso, `resourcesDir` debe ser la ruta del repositorio. No uses `node --import tsx`, porque no resuelve los módulos del motor.

```powershell
$env:TSX_TSCONFIG_PATH = "C:\ruta\ai-videogen\tsconfig.json"
npx --prefix C:\ruta\ai-videogen tsx mi-montaje.ts
```

`storageDir` es la carpeta de proyectos, base de datos y exportaciones. `resourcesDir` es la raíz del repositorio, donde están las migraciones, las fuentes y `node_modules`. También puedes indicar `ffmpeg`, `ffprobe`, `node` y `hyperframesCli`. Si omites un valor, se usa la variable de entorno de siempre, como `STORAGE_DIR` o `FFMPEG_PATH`. Configura las rutas antes de abrir el primer proyecto.

## Qué puedes hacer

| Método | Uso |
| --- | --- |
| `editor.projects()`, `editor.project(id)` | Lista los proyectos o abre uno. Falla si el proyecto no existe. |
| `project.timeline()`, `project.edit(doc => …)` | Lee el montaje o aplica un cambio y guarda una revisión nueva. |
| `project.import(archivos, { place })` | Importa archivos locales. Con `reference` los guarda como referencia. |
| `project.removeSilences()` | Corta los silencios de los clips de vídeo, o de audio si no hay vídeo. Acepta `clipIds`. |
| `project.addCaptions()` | Transcribe el audio real y añade subtítulos que siguen las palabras del montaje. |
| `project.runTool(nombre, datos)` | Ejecuta cualquier herramienta del estudio. `editor.tools()` lista sus esquemas JSON. |
| `project.export(ruta, opciones)` | Renderiza el MP4 y espera. Acepta `onProgress` y `signal` para cancelar. |

Las funciones puras del montaje, como `splitClip`, `moveItem`, `trimItem` y `removeItems`, se exportan desde el mismo archivo. Úsalas dentro de `project.edit`.

Una herramienta puede llamar a un proveedor de pago, igual que desde el estudio. No edites el mismo proyecto desde dos procesos a la vez.
