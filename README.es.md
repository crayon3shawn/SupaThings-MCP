# SupaThings MCP

[![npm version](https://img.shields.io/npm/v/supathings-mcp.svg)](https://www.npmjs.com/package/supathings-mcp)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)

SupaThings MCP es un servidor MCP para Things 3 en macOS.

Se construyó para resolver una brecha real: los agentes de IA pueden escribir en Things con `things:///`, pero no pueden entender bien la estructura real de tus proyectos usando solo comandos URL.

SupaThings combina lecturas desde SQLite con escrituras por la URL oficial de Things, para que los agentes puedan entender contexto y ejecutar acciones con mayor seguridad.

## Tabla de contenido

- [Inicio rápido](#inicio-rápido)
- [Qué hace este servidor MCP (y por qué existe)](#qué-hace-este-servidor-mcp-y-por-qué-existe)
- [Alcance actual (v0.4.0)](#alcance-actual-v040)
- [Cómo funciona](#cómo-funciona)
- [Filosofía Things-native](#filosofía-things-native)
- [Flujos recomendados](#flujos-recomendados)
- [Herramientas disponibles](#herramientas-disponibles)
- [Eficiencia de tokens y contexto](#eficiencia-de-tokens-y-contexto)
- [Requisitos](#requisitos)
- [Build y pruebas smoke](#build-y-pruebas-smoke)
- [Empaquetado y release](#empaquetado-y-release)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Atribución](#atribución)
- [Soporte](#soporte)
- [Licencia](#licencia)

## Inicio rápido

### 1) Ejecutar con npx (sin instalar)

```bash
npx -y supathings-mcp
```

### 2) Instalación global desde npm

```bash
# Instalar globalmente
npm install -g supathings-mcp

# Ejecutar
supathings-mcp
```

Alias disponible:

```bash
things-mcp
```

### 3) Build desde código fuente

```bash
npm install
npm run build
node dist/index.js
```

### 4) Ejemplo de configuración MCP

```json
{
  "mcpServers": {
    "supathings": {
      "command": "npx",
      "args": ["-y", "supathings-mcp"]
    }
  }
}
```

### 5) Configurar MCP en tu cliente (copy/paste)

Codex:

```bash
codex mcp add supathings -- npx -y supathings-mcp
```

Claude Code:

```bash
claude mcp add --transport stdio supathings -- npx -y supathings-mcp
```

Gemini CLI:

```bash
gemini mcp add -s user supathings npx -y supathings-mcp
```

## Qué hace este servidor MCP (y por qué existe)

Un servidor MCP expone herramientas bajo un protocolo estándar para que los clientes de IA puedan invocarlas programáticamente.

En Things hay dos realidades:

- La URL `things:///` es excelente para crear, actualizar y navegar ítems.
- Los comandos URL por sí solos no exponen todo el contexto estructural (jerarquía de proyectos, headings, relaciones de checklist, resúmenes de planificación).

SupaThings existe para unir esas dos capas.

Enfoque técnico:

- Ruta de lectura: consulta SQLite local de Things para obtener estructura y contexto.
- Ruta de escritura: ejecuta acciones oficiales `things:///` para mantener compatibilidad segura.
- Ruta semántica: agrega herramientas de inferencia y validación de headings, resumen de proyecto y sugerencia de ubicación de tareas.

Beneficios prácticos:

- Mejores decisiones: los agentes ubican tareas bajo el heading correcto.
- Menor costo de contexto: respuestas compactas en lugar de dumps largos.
- Automatización más segura: las escrituras usan la superficie oficial de Things.
- Flujo más predecible: separación clara entre entender datos y mutar datos.

## Alcance actual (v0.4.0)

Release actual: `0.4.0`

Alcance entregado hoy:

- Superficie: `37` herramientas MCP
- Modelo de lectura: SQLite local de Things (áreas, proyectos, headings, tareas, tags, checklist)
- Modelo de escritura: esquema oficial `things:///`
- Capa semántica: inferencia/validación de headings, resumen estructural, sugerencia de ubicación de tareas
- Acciones AppleScript opcionales: habilitadas en runtime

Límites actuales:

- Requiere macOS + Things instalado localmente
- las filas de plantillas recurrentes se excluyen intencionalmente de las lecturas
- los headings se garantizan mejor al crear proyectos nuevos
- agregar headings faltantes en proyectos existentes sigue limitado por capacidades de Things

## Cómo funciona

Modelo de tres capas:

- Capa SQLite para lecturas ricas de la data local de Things
- Capa `things:///` para escrituras, actualizaciones, movimientos y navegación
- Capa AppleScript opcional para acciones ligeras (`show-quick-entry`, `log-completed`, `empty-trash`)

Este diseño es intencional: leer desde la verdad local, escribir por la API oficial soportada por Things.

## Filosofía Things-native

SupaThings es intencionalmente opinionado: Things debe tratarse como Things.

Los headings se modelan como agrupadores semánticos (categorías, bloques de trabajo, entregables), no como board tipo Jira por defecto.

Eso afecta:

- cómo se infieren headings
- cómo se resume un proyecto
- cómo se sugiere la ubicación de tareas

## Flujos recomendados

### Proyecto nuevo con headings

1. `suggest-headings`
2. `create-project-with-headings`
3. opcionalmente verificar con `get-projects` o `get-project-structure`

### Proyecto existente con headings faltantes

1. `get-headings` o `suggest-headings`
2. crear manualmente los headings faltantes en Things
3. `validate-headings`
4. crear o mover tareas bajo esos headings

Por qué: crear headings es más confiable durante la creación de un proyecto nuevo.

### Proyecto existente con estructura ya creada

1. `get-project-structure`
2. `summarize-project`
3. `suggest-task-placement`
4. crear o mover tareas en los headings sugeridos

## Herramientas disponibles

Herramientas expuestas actualmente: `37`

| Categoría | Herramientas |
| --- | --- |
| Lectura e inspección | `app-status`, `version`, `get-areas`, `get-tags`, `get-projects`, `get-headings`, `get-project-structure`, `get-todos`, `get-inbox`, `get-today`, `get-upcoming`, `get-anytime`, `get-someday`, `get-logbook`, `get-trash`, `get-tagged-items`, `get-recent`, `search-todos`, `search-items`, `search-advanced` |
| Planificación semántica | `suggest-headings`, `validate-headings`, `suggest-task-placement`, `summarize-project` |
| Escritura y navegación | `add-todo`, `add-project`, `create-project-with-headings`, `update`, `update-project`, `update-todo`, `show`, `show-item`, `search`, `json` |
| AppleScript opcional | `show-quick-entry`, `log-completed`, `empty-trash` |

Si Apple Events no está disponible, estas herramientas fallan de forma controlada.

## Eficiencia de tokens y contexto

SupaThings está diseñado para reducir gasto de contexto en flujos con IA.

Características actuales:

- respuestas de texto concisas
- payload estructurado sin duplicar JSON completo en el texto
- `detail: "compact" | "full"` en herramientas principales de lectura/búsqueda
- `limit` en herramientas principales de listas/búsqueda
- `get-project-structure` para inspección estructural liviana
- `summarize-project` para resumen orientado a planificación
- `suggest-task-placement` para sugerencia semántica de ubicación

## Requisitos

- macOS
- Things 3 instalado localmente
- Node.js 22+
- npm 10+
- permiso Apple Events solo si quieres usar acciones AppleScript opcionales

## Build y pruebas smoke

```bash
npm run build
npm run smoke
npm run smoke:mcp
```

Cobertura smoke actual:

- arranque del servidor por stdio
- listado de herramientas
- disponibilidad de la app Things
- acceso SQLite
- inspección de proyectos y headings
- herramientas semánticas (`suggest-headings`, `get-project-structure`, `suggest-task-placement`, `summarize-project`)

## Empaquetado y release

### Crear tarball local

```bash
npm pack
```

### Guía completa de release

Ver:

- `docs/PUBLISHING_GUIDE.md`

Resumen rápido:

1. Validar build y pruebas smoke.
2. Commit y push a tu repo de GitHub.
3. Crear y publicar tag anotado (por ejemplo `v0.4.0`).
4. Crear release en GitHub desde ese tag.
5. Publicar en npm (`npm publish --access public`).
6. Verificar `npx -y supathings-mcp` y comandos de setup para clientes.

## Estructura del proyecto

- [src/index.ts](src/index.ts): entrypoint del servidor MCP
- [src/views.ts](src/views.ts): serializadores compact/full
- [src/headings.ts](src/headings.ts): semántica e inferencia de headings
- [src/project-structure.ts](src/project-structure.ts): análisis estructural de proyectos
- [src/task-placement.ts](src/task-placement.ts): sugerencias de ubicación por heading
- [src/project-summary.ts](src/project-summary.ts): resúmenes orientados a planificación
- [scripts/smoke-test.mjs](scripts/smoke-test.mjs): smoke test de entorno estructural
- [scripts/mcp-smoke.mjs](scripts/mcp-smoke.mjs): smoke test del protocolo MCP
- [scripts/install-clients.sh](scripts/install-clients.sh): instalador MCP multi-cliente
- [scripts/uninstall-clients.sh](scripts/uninstall-clients.sh): desinstalador MCP multi-cliente
- [docs/PUBLISHING_GUIDE.md](docs/PUBLISHING_GUIDE.md): guía de publicación GitHub + npm

## Atribución

Este proyecto se basa en trabajo e ideas previas de:

- [jimfilippou/things-mcp](https://github.com/jimfilippou/things-mcp)
- [hald/things-mcp](https://github.com/hald/things-mcp)
- [thingsapi/things.py](https://github.com/thingsapi/things.py)

Detalles de licencia y atribución en [LICENSE](LICENSE) y [NOTICE](NOTICE).

## Soporte

- 🐛 Bug Reports: Open an issue on GitHub ([Issues](https://github.com/jimfilippou/things-mcp/issues))
- 💡 Feature Requests: Open an issue with enhancement label ([New issue](https://github.com/jimfilippou/things-mcp/issues/new))
- 📚 Documentation: Check the Things URL scheme docs ([Things URL Scheme](https://culturedcode.com/things/support/articles/2803573/))
- 💬 Questions: Open a discussion on GitHub ([Discussions](https://github.com/jimfilippou/things-mcp/discussions))

## Licencia

Apache-2.0. Ver [LICENSE](LICENSE) y [NOTICE](NOTICE).
