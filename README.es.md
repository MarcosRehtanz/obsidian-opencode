# OpenCode Agents

[English](README.md)

Creá agentes de [OpenCode](https://opencode.ai) desde Obsidian, dales contexto reutilizable a partir de tus notas y mirá qué ocupa su ventana de contexto antes de enviar un mensaje. Incluye un panel de chat que trabaja sobre tu vault.

![La ficha de un agente llamado «jardinero»: sus instrucciones y, al lado, cada capa que recibe el modelo con su tamaño](docs/images/es/agents.png)

## Funciones

### Agentes

- Crear, editar, duplicar y eliminar agentes sin abrir carpetas ocultas: los del vault (`.opencode/agents/`) y los globales (`~/.config/opencode/agents/`).
- Elegir el modelo, las instrucciones, dónde aparece el agente y sus permisos para editar archivos, ejecutar comandos y buscar en la web.
- Se conservan los comentarios, los campos desconocidos y las reglas de permisos propias del archivo.
- Agrupar agentes con etiquetas.

### Pila de contexto

La ficha de cada agente muestra lo que recibe el modelo al empezar una sesión, capa por capa y con su tamaño aproximado: reglas del vault (`AGENTS.md`), instrucciones del agente y contextos. Compara el total con la ventana de contexto del modelo.

### Contextos

Un contexto es una nota común con una instrucción y enlaces a otras notas. Al asignarlo a un agente, el plugin envía el contenido completo de esas notas cada vez que empieza una sesión del chat con ese agente.

```markdown
---
opencode: contexto
---
## Instrucción
Estado y decisiones del proyecto. No reviertas decisiones sin preguntar.

## Notas incluidas
- [[Proyectos/Huerta/Plan]]
- [[Proyectos/Huerta/Decisiones]]
```

También funcionan en inglés: `opencode: context`, `## Instruction` y `## Included notes`.

### Herramientas

Ver servidores MCP, skills, comandos `/` y permisos guardados. Conectar o desconectar servidores MCP y revocar permisos.

### Enlaces entre notas

Los agentes le pueden preguntar a Obsidian cómo se conectan tus notas, con el mismo índice que dibuja la vista gráfica. No hay que configurar nada. Probá con:

- ¿Qué notas enlazan a esta?
- ¿Cuáles la mencionan sin enlazarla?
- ¿Cómo se conectan estas dos notas?
- ¿Qué notas no tiene enlazadas nadie y qué enlaces están rotos?

Las respuestas son listas de notas, así el agente lee solo las que necesita. Se puede desactivar en los ajustes.

### Chat

- Varios chats a la vez, uno por panel, con un gestor para buscarlos, renombrarlos y borrarlos.
- Adjuntar la nota activa, una selección o imágenes. `@` menciona una nota y `/` ejecuta un comando. Una nota adjunta ofrece sumar también las notas que enlaza (hasta 20, primero las más enlazadas).
- Aprobar o rechazar acciones cuando OpenCode pide permiso.
- Insertar una respuesta en la nota activa o guardarla como nota nueva, o exportar el chat entero como nota.
- Bifurcar un chat para probar otro camino sin perder el original, entero o desde cualquiera de tus mensajes. Para cambiar un mensaje y reenviarlo, el plugin abre una copia hasta ese mensaje: el original queda como estaba.
- Resumir un chat largo cuando llena la ventana de contexto del modelo. El agente se queda con el resumen; la charla completa sigue guardada y a la vista.

### Ver y deshacer cambios

![El chat pide permiso para editar la nota «Plan» y muestra la línea que reemplazaría](docs/images/es/approve.png)

- Cuando OpenCode pide permiso para editar una nota, ves qué agregaría y qué quitaría antes de aprobarlo.
- Cada respuesta termina con los archivos que cambió, sus diferencias y un botón para deshacerlos, de a uno o todos juntos. También se pueden rehacer.
- Al deshacer se conserva lo que hayas editado en otra parte de la nota. Si cambió ese mismo texto, el plugin no toca la nota y te avisa. Una nota creada por el agente va a la papelera.
- No hace falta Git.

![Después de la respuesta, la lista de archivos cambiados con sus diferencias y botones para deshacerlos](docs/images/es/undo.png)

La lista no incluye todo: no aparecen los cambios hechos con comandos de la terminal ni por subagentes. Si el agente reemplaza un archivo entero y no se llegó a leer el texto anterior, el cambio se muestra pero no se puede deshacer. Guardá copias de las notas que te importan.

## Requisitos

- Obsidian 1.8.7 o posterior, en escritorio.
- [OpenCode](https://opencode.ai) 2.5 o posterior, instalado y con un modelo disponible.
- Linux, macOS o Windows.

La interfaz está en inglés y en español, y sigue el idioma de Obsidian.

## Primeros pasos

1. Activá el plugin y elegí el ícono del robot en la barra lateral para abrir el chat.
2. Si no tenés OpenCode, el chat te muestra cómo instalarlo. Cuando esté listo, elegí **Reintentar**.
3. Ejecutá **OpenCode Agents: Abrir agentes** desde la paleta de comandos para crear tu primer agente.

Si el plugin no encuentra OpenCode, indicá su ruta en los ajustes.

## Privacidad y permisos

El plugin no tiene telemetría, publicidad ni cuentas propias. Para funcionar, hace lo siguiente:

- **Ejecuta un programa en tu computadora.** Inicia el `opencode` que tengas instalado, con el vault como carpeta de trabajo. OpenCode puede leer y editar archivos y ejecutar comandos, según sus permisos y los que apruebes.
- **Red.** El plugin solo se conecta al servicio de OpenCode de tu propia computadora. Para que los agentes consulten los enlaces entre notas, además escucha en un puerto local (`127.0.0.1`), al que no llegan otras computadoras. Solo le responde a OpenCode, con una clave que cambia cada vez, y no puede modificar nada. OpenCode envía tus mensajes, las notas adjuntas, los contextos y lo que lean sus herramientas al proveedor del modelo que elijas, según sus condiciones. Algunos proveedores piden una cuenta o cobran por el uso.
- **Archivos fuera del vault:**

| Ruta | Acceso | Para qué |
|---|---|---|
| `~/.config/opencode/agents/` | Lectura y escritura | Gestionar los agentes globales. Solo cambian al guardar, renombrar o eliminar un agente |
| `~/.config/opencode/commands/` | Lectura | Mostrar los comandos personales |
| `~/.config/opencode/service.json` | Lectura | Obtener la contraseña del servicio local de OpenCode. Solo se envía a ese servicio |
| `~/.config/obsidian-opencode/etiquetas.json` | Lectura y escritura | Guardar las etiquetas de los agentes, compartidas por todos tus vaults |
| `~/.opencode/bin/opencode` | Ejecución | Ubicación por defecto de OpenCode |

## Desarrollo

Ver la sección [Development](README.md#development) del README en inglés.

## Licencia

[MIT](LICENSE). Es un proyecto independiente, sin relación con OpenCode ni con Obsidian.
