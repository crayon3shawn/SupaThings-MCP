export function normalizeHeadingName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function uniqueHeadingNames(values: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values.map((entry) => entry.trim()).filter(Boolean)) {
    const normalized = normalizeHeadingName(value);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(value);
  }

  return result;
}

export function inferHeadingTemplate(input: {
  projectTitle?: string;
  goal?: string;
  workType?: string;
}) {
  const haystack = `${input.projectTitle ?? ""} ${input.goal ?? ""} ${
    input.workType ?? ""
  }`.toLowerCase();

  // En Things preferimos headings como agrupadores semánticos.
  // Evitamos estados de workflow tipo board (Backlog, In Progress, QA, etc.)
  // salvo que en el futuro el usuario lo pida explícitamente.

  if (/(portfolio|portafolio|case study|ux|ui|design|rediseño|redesign)/.test(haystack)) {
    return [
      "Investigación",
      "Estrategia",
      "Diseño",
      "Contenido",
      "Entregables",
      "Lanzamiento",
    ];
  }

  if (/(marketing|social|content|contenido|reels|post|campaign|campaña)/.test(haystack)) {
    return [
      "Ideas",
      "Plan de contenido",
      "Producción",
      "Publicación",
      "Medición",
    ];
  }

  if (/(software|app|web|frontend|backend|mcp|api|feature|producto)/.test(haystack)) {
    return [
      "Alcance",
      "Producto",
      "Implementación",
      "Integraciones",
      "Validación",
      "Lanzamiento",
    ];
  }

  if (/(course|curso|workshop|taller|learning|aprendizaje)/.test(haystack)) {
    return [
      "Planeación",
      "Contenido",
      "Materiales",
      "Producción",
      "Difusión",
      "Entrega",
    ];
  }

  if (/(personal|life|vida|hogar|home|organizar|rutina)/.test(haystack)) {
    return [
      "Pendientes clave",
      "Gestiones",
      "Compras",
      "Coordinación",
      "Seguimiento",
    ];
  }

  return [
    "Contexto",
    "Planificación",
    "Recursos",
    "Ejecución",
    "Cierre",
  ];
}

export function buildHeadingCreationPrompt(input: {
  projectTitle?: string;
  suggestedHeadings: string[];
  missingHeadings?: string[];
}) {
  const projectName = input.projectTitle?.trim() || "este proyecto";
  const target = input.missingHeadings?.length
    ? input.missingHeadings
    : input.suggestedHeadings;
  const quoted = target.map((heading) => `"${heading}"`).join(", ");

  return `Antes de seguir, crea manualmente estos headings en Things dentro de ${projectName}: ${quoted}. Cuando estén listos, avísame y continuaré ubicando las tareas debajo del heading correcto.`;
}

export function buildNewProjectStructurePrompt(input: {
  projectTitle?: string;
  suggestedHeadings: string[];
}) {
  const projectName = input.projectTitle?.trim() || "este proyecto";
  const quoted = input.suggestedHeadings.map((heading) => `"${heading}"`).join(", ");

  return `Para un proyecto nuevo en Things, crea automáticamente ${projectName} con estos headings usando la tool JSON o la tool semántica de creación estructurada: ${quoted}. No le pidas al usuario que cree estos headings manualmente.`;
}
