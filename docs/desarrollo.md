# Notas de desarrollo

## Código

| Archivo | Qué hace |
|---|---|
| `src/main.ts` | Registro de vistas, comandos y eventos del vault |
| `src/view.ts` | Chat |
| `src/agents-view.ts` | Pestaña de agentes y ficha con la pila |
| `src/contexts-panel.ts`, `src/tools-panel.ts` | Secciones Contextos y Herramientas |
| `src/acp-client.ts` | Proceso `opencode acp` (JSON-RPC) y API de OpenCode |
| `src/agents-store.ts`, `src/contexts-store.ts` | Lectura y escritura de archivos |
| `src/changes-model.ts`, `src/changes-store.ts` | Cambios del agente: leer parches, revertirlos y escribir en el vault |
| `src/changes-card.ts`, `src/diff-view.ts` | Tarjeta de cambios y diferencias |
| `src/tool-server.ts` | Servidor MCP local: las herramientas del plugin que usan los agentes |
| `src/links-tools.ts`, `src/links-model.ts`, `src/vault-links.ts` | Consultas sobre los enlaces entre notas, con el índice de Obsidian |
| `src/chat-actions-model.ts` | Bifurcar y resumir chats: IDs de mensajes, nombres de las copias y estado del resumen |
| `src/platform.ts` | Diferencias entre Linux, Mac y Windows: dónde buscar OpenCode, PATH y comparación de rutas |
| `src/setup-guide.ts` | Pasos para instalar OpenCode cuando no se encuentra |
| `src/i18n.ts`, `src/locales/es.ts` | Idioma: inglés en el código, traducción al español |
| `src/*-model.ts`, `src/context-stack.ts`, `src/opencode-api.ts` | Lógica pura, cubierta por los tests |

### Lo que hay que saber de la API de OpenCode (2.5)

- Toda consulta lleva `location[directory]=<vault>`; sin él responde sobre `~`.
  La primera consulta sobre un vault puede venir incompleta: se reintenta. Los
  agentes llegan en tres tandas: ninguno, solo los propios y todos.
- Las instrucciones de sesión y los cuerpos grandes van por **HTTP directo** al
  servicio local (URL de `GET /api/info`, usuario `opencode` y contraseña de
  `~/.config/opencode/service.json`): `opencode api -d` pasa el cuerpo como
  argumento y Linux lo limita a 128 KB.
- Cada entrada de instrucciones admite **256 KB medidos en JSON**; los
  contextos más grandes se parten en `clave`, `clave.2`, … La clave debe
  cumplir `^[a-z0-9][a-z0-9._-]*$`.
- Los servidores MCP que se pasan en `session/new` o `session/load` quedan para todas las
  sesiones de ese vault hasta que se cierra el proceso `opencode acp`; no pasan a otros
  procesos ni aparecen en `/api/mcp`. No se pueden quitar antes: por eso el servidor del
  plugin deja de contestar si se desactiva en los ajustes. Con dos vaults abiertos, cada
  uno usa el suyo aunque se llamen igual. Solo se aceptan por HTTP. El modelo no los ve
  como herramientas sueltas: los llama desde `execute`, con código
  (`tools.<servidor>.<herramienta>`).
- Conectar o desconectar un MCP vale hasta reiniciar OpenCode; no cambia la configuración.
- Bifurcar: `POST /api/session/{id}/fork`, con `{ before: <ID del mensaje> }` para cortar
  antes de un mensaje. La copia no lleva `parentID`, así que aparece en la lista de chats;
  OpenCode la titula «… (fork #1)» siempre, por eso el plugin la renombra.
- `GET /api/session/{id}/message` devuelve del más nuevo al más viejo salvo `order=asc`.
  Al reabrir un chat, ACP manda el ID de cada mensaje del usuario (`messageId`); en los que
  se envían en vivo no viene, y el plugin los ubica por orden.
- Resumir: `POST /api/session/{id}/compact` lo deja en cola y corre enseguida si el chat
  está quieto. Un mensaje nuevo mientras tanto lo corta («Compaction was interrupted»):
  por eso el panel encola lo que se escriba hasta que termina. El estado se lee en
  `GET /api/session/{id}/message/{id del resumen}`.
- En permisos V2 la acción de la terminal se llama `shell`.
- `session.diff` y `session.revert` **solo funcionan si el vault tiene Git**; sin Git
  responden bien, pero vacíos. Por eso el plugin revierte los parches por su cuenta.
- El `oldText`/`newText` de una edición terminada se arma leyendo el archivo actual:
  al reabrir un chat puede faltar o no ser lo que había. Lo estable es el parche de
  `rawOutput.metadata.files`. `write` no lo manda.
- `rawInput.path` puede ser relativa; `locations` trae la ruta absoluta.
- Los subagentes corren en otra sesión y sus ediciones no llegan a la del padre.
- Si el servicio se reinicia con un chat en curso, OpenCode lo retoma solo.
