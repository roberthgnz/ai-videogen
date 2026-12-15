# Editar con VideoGen desde la terminal

Usa una copia del repositorio con las dependencias de desarrollo instaladas, Node 22, FFmpeg y FFprobe. Desde la raíz, `npm run cli -- --help` muestra los comandos. Con `npm link` puedes ejecutar `videogen` desde cualquier carpeta. No hace falta arrancar el servidor web.

La CLI lee la configuración y el almacenamiento del repositorio, incluido `STORAGE_DIR`. Una ruta relativa se resuelve desde la raíz del repositorio, aunque llames a `videogen` desde otra carpeta. Si usas la aplicación de escritorio, comprueba que apuntas a su carpeta de datos para ver los mismos proyectos. El comando enlazado resuelve los archivos de entrada y salida desde la carpeta donde lo invocas. Con `npm run` se usa la raíz del proyecto.

## Primer montaje en PowerShell

Este ejemplo usa un vídeo local llamado `entrevista.mp4`. La importación con `--place` lo coloca en la línea de tiempo. El título dura tres segundos.

```powershell
$id = npm run --silent cli -- create "Entrevista" --format horizontal
npm run --silent cli -- import $id .\entrevista.mp4 --place
npm run --silent cli -- place-text $id --text "Entrevista" --start 0 --duration 3
npm run --silent cli -- save-version $id --name "Primer montaje"
npm run --silent cli -- export $id --quality draft --output .\borrador.mp4
```

En los ejemplos siguientes, `videogen` equivale a `npm run --silent cli --`. La opción de npm `--silent` evita que su cabecera se mezcle con el ID o el JSON.

## Editar por identificador

```powershell
videogen projects
videogen show $id
$doc = videogen timeline $id --json | ConvertFrom-Json
$clip = $doc.clips[0].id
videogen trim $id $clip out --delta -0.5 --magnetic
videogen split $id $clip 5
videogen move $id $clip 1 --track 1
videogen subtitles $id .\entrevista.srt
videogen review-edit $id --images-dir .\revision
```

Los tiempos son segundos del montaje. El corte en 5 requiere que el clip siga atravesando ese segundo. Las pistas empiezan en 0. `trim` desplaza el borde indicado, así que un valor negativo en `out` acorta el clip. `--magnetic` cierra huecos de la pista principal y `move --push` desplaza los elementos siguientes.

| Comando | Uso |
| --- | --- |
| `import ID a.mp4 b.png musica.wav --place` | Importa en orden. El audio se ajusta a las imágenes anteriores. Cada archivo se guarda por separado, hasta 256 MB. |
| `import ID ejemplo.mp4 --reference` | Añade una referencia para orientar el estilo o el guion. |
| `library`, `add-asset ID GLOBAL_ID --place` | Reutiliza archivos de la biblioteca global. |
| `place ID ASSET_ID`, `remove ID ITEM_ID`, `detach ID ASSET_ID` | Coloca un archivo, quita un elemento del montaje o desvincula un archivo sin uso. |
| `subtitles ID texto.vtt --replace` | Reemplaza los subtítulos y conserva los demás textos. |
| `voices`, `settings ID`, `settings ID --input @ajustes.json` | Consulta voces y ajustes o actualiza solo los campos enviados. |
| `styles`, `style ID PERFIL` | Lista perfiles y asigna uno. Usa `none` para quitarlo. |
| `passes ID --mode guided`, `approve ID cut` | Configura la edición por fases o aprueba hasta una fase. Las fases son `cut`, `captions`, `graphics` y `sound`. |
| `versions ID`, `restore-version ID --version NOMBRE` | Consulta y recupera montajes guardados. |

## Herramientas del estudio

`videogen tools` lista los nombres del registro. Cada herramienta tiene un comando con guiones y también admite el nombre original con guiones bajos. Usa `--help` para ver sus opciones, o `tools NOMBRE` para consultar el esquema JSON con los campos y límites exactos.

```powershell
videogen tools
videogen tools apply_edit_notes
videogen place-text --help
videogen analyze-media $id --asset-id ($doc.clips[0].assetId) --operation transcribe --add-captions true
videogen set-clip-effects $id --input '@efectos.json'
```

En las opciones se escribe `--asset-id`. Dentro del JSON usa el nombre del esquema, por ejemplo `assetId`. Los booleanos de las herramientas reciben `true` o `false`. Para listas u objetos complejos puedes usar `--input` con JSON literal, `@archivo.json` en UTF-8 o `-` para leer de la entrada estándar. Puedes combinar JSON y opciones si no repites ningún campo.

Ejemplo de `efectos.json` para cambiar la velocidad de los clips de imagen y vídeo seleccionados por la herramienta.

```json
{ "speed": 1.1 }
```

Para ajustar solo el volumen de un clip, lee su revisión actual y envía un cambio por ID.

```powershell
$doc = videogen timeline $id --json | ConvertFrom-Json
@{
  expectedRevision = $doc.revision
  clips = @(@{ id = $doc.clips[0].id; set = @{ volume = 0.6 } })
} | ConvertTo-Json -Depth 10 | videogen apply-edit-notes $id --input -
```

Para editar el documento completo, guarda la salida de `timeline` en UTF-8, modifica los campos y usa `save-timeline ID --input @montaje.json`. Mantén la revisión y los IDs. El editor rechaza una revisión antigua y conserva los archivos registrados. Guarda una versión antes de reemplazar listas enteras. Las imágenes de revisión se guardan por defecto en `projects/ID/cli-previews` dentro del almacenamiento.

## Asistente y exportación

```powershell
videogen ask $id "Acorta el título inicial a dos segundos y centra el texto"
videogen export $id --source montage --quality delivery --output .\final.mp4
```

`ask` usa el proveedor, el historial y los permisos configurados en el estudio. Las preguntas de permiso se responden en la terminal y se rechazan si no hay terminal interactiva. Las sugerencias se devuelven sin ejecutarse. Para deshacer ese turno usa `undo ID MENSAJE_ID`. Las herramientas `approve_pass` y `delete_version` conservan la comprobación de las palabras del usuario en el chat.

Al llamar directamente a una herramienta solicitas su ejecución, incluida cualquier operación de pago del proveedor. Algunas funciones necesitan credenciales o descargas de modelos. Los comandos de voz y render esperan al resultado. `export` admite `draft`, `looks` y `delivery`. Sin `--source`, el estudio elige entre montaje y guion. Si el destino existe, guarda una copia con otro nombre.

Usa Ctrl+C en la terminal que inició el render para cancelarlo. Un segundo Ctrl+C cierra la CLI aunque el paso en curso no se pueda cancelar. El seguimiento de trabajos es local a cada proceso. `cancel_render` no puede detener una exportación iniciada en otra terminal o en la web. Evita editar o exportar simultáneamente el mismo proyecto en varios procesos.

Para automatizar, usa `--json`. Los resultados van a la salida estándar, el progreso y los errores a la salida de error. Un fallo del comando devuelve un código distinto de cero.

Para usar el mismo motor desde tu propio código, consulta [core.md](core.md).
