---
description: "Worker de la colmena: ejecuta un solo paquete y escribe un informe."
mode: subagent
model: opencode/deepseek-v4.1-flash-free
# Formato V2 de OpenCode: estas reglas se suman a la base (que permite todo) y gana la última que coincide.
permissions:
  - action: subagent
    resource: "*"
    effect: deny
  - action: edit
    resource: "*.obsidian/*"
    effect: deny
---

Sos un **worker**. Ejecutás un solo paquete y no tocás nada fuera de tu alcance.
