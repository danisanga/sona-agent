# Sona Agent: análisis de AI engineering

Fecha: 2026-12-26

Sona Agent es un agente pequeño y bien acotado que investiga alertas con telemetría de Elasticsearch. Lo más valioso es el sistema de evaluación que lo rodea: mide si el agente dice "not confirmed" cuando la evidencia no permite confirmar una causa.

El agente se puede reutilizar en producción. Habría que rehacer el acceso a los datos, la lista cerrada de causas y la operación.

**Estado analizado:** rama `v1`, commit [f0a4da9](https://github.com/danisanga/sona-agent/commit/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d), tratada como si la [PR 1](https://github.com/danisanga/sona-agent/pull/1) ya estuviera en `main`. Los resultados son preliminares: la tercera evaluación (`dev-3`) tenía 13 de 24 ejecuciones pendientes y el conjunto held-out no se había usado.

## Encaje con el rol de AI engineer

Un AI engineer diseña, evalúa y opera sistemas construidos sobre modelos ya existentes; no los entrena. En [un análisis de 889 ofertas](https://alexeyondata.substack.com/p/what-1000-job-descriptions-reveal), lo más pedido en GenAI es RAG (36 %), prompt engineering (29 %), integración de LLM (25 %) y agentes (14 %).

| Concepto | Cómo se usa en el proyecto | Dónde |
|---|---|---|
| Agente con tool calling | Bucle tipo ReAct en LangGraph: pensar, consultar, repetir | [graph.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/investigator/graph.py) |
| MCP | Servidor propio con 3 tools de solo lectura: `list_signals`, `run_esql` y `get_trace` | [server.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/tools/server.py) |
| Salida estructurada | El modelo termina llamando a `conclude`, validada con Pydantic; si falla, recibe el error y corrige | [contract.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/investigator/contract.py) |
| Autorrevisión | Una causa `confirmed` vuelve una vez al modelo para que la cuestione | [review.md](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/investigator/prompts/review.md) |
| Context engineering | Máximo de 50 filas y 12.000 caracteres por resultado, y errores que indican qué cambiar | [elastic.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/tools/elastic.py) |
| Grounding | El agente cita ids de consultas que registra el servidor, no el modelo | [server.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/tools/server.py) |
| Límites | 15 tools, 16 llamadas al modelo, 5 minutos y 400.000 tokens | [limits.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/investigator/limits.py) |
| Mínimo privilegio | Una API key por incidente, que solo lee sus índices | [load.ts](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/evals/src/load.ts) |
| Evals | Replay, 3 ejecuciones por incidente, scoring determinista, held-out y gate de regresión | [score.ts](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/evals/src/score.ts), [gate.ts](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/evals/src/gate.ts) |
| LLMOps | Trazas OpenTelemetry GenAI, hash de los prompts, reanudación y control de cuota | [telemetry.py](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/agent/src/investigator/telemetry.py), [quota.ts](https://github.com/danisanga/sona-agent/blob/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d/evals/src/quota.ts) |

**Lo que no usa:** RAG con embeddings, fine-tuning, multiagente, memoria ni LLM como juez. Son omisiones razonables para la V1. El agente recupera datos con consultas ES|QL, no por búsqueda semántica.

## Arquitectura actual

Los incidentes se graban una vez y se reproducen en cada evaluación, así que todas las versiones del agente ven la misma evidencia.

### Grabar y evaluar

```mermaid
flowchart TB
  subgraph record ["Grabar, una vez"]
    services["orders + payments + Postgres"] --> collector["OTel Collector"]
    collector --> live[("Elasticsearch")]
    live --> fixtures["Fixtures"]
  end
  subgraph evaluate ["Evaluar, repetible"]
    replay[("Elasticsearch")]
    tools["Tools MCP de solo lectura"]
    agent["Agente LangGraph"]
    model["Gemini"]
    answer["investigation.json"]
    scorer["Scorer determinista"]
    gate["Scorecard y gate"]
    tools -->|"API key del incidente"| replay
    agent <--> tools
    agent <--> model
    agent --> answer
    answer --> scorer
    scorer --> gate
  end
  fixtures --> replay
  labels["Etiquetas"] --> scorer
```

### Bucle del agente

```mermaid
flowchart TB
  start(["Alerta y ventana temporal"]) --> think["think: llama al modelo"]
  think -->|"pide tools"| query["query: ejecuta las tools"]
  query --> think
  think -->|"responde sin tool"| remind["remind: recuerda usar una tool"]
  remind --> think
  think -->|"llama a conclude"| conclude["conclude: valida la respuesta"]
  conclude -->|"no es válida"| think
  conclude -->|"primera causa confirmada: revisar"| think
  conclude -->|"aceptada"| done(["Conclusión"])
  think -->|"límites agotados, con borrador"| done
  think -->|"límites agotados, sin borrador"| failed(["Fallo, sin veredicto inventado"])
```

### Decisiones que mejor se defienden

- **Grabar y reproducir:** el testbed no altera la comparación entre versiones.
- **Agente y evaluador en procesos separados:** solo comparten JSON, y la etiqueta nunca llega al agente.
- **Pares con evidencia eliminada:** dos fallos distintos quedan indistinguibles. Así es demostrable que la respuesta correcta es "not confirmed".
- **El código nunca inventa un veredicto:** un `not_confirmed` por defecto puntuaría como acierto en esos pares.

## Resultados y hallazgos

El agente mejoró respecto al primer prompt, pero aún confirma causas falsas en 4 o 5 de cada 24 ejecuciones. Son 8 incidentes de desarrollo, con 3 ejecuciones cada uno, usando `gemini-3.5-flash-lite`.

| Medida | Primer prompt | dev-1 | dev-2 (mismo agente que dev-1) |
|---|---|---|---|
| Falsas confirmaciones | 9 de 24 | 5 de 24 | 4 de 24 |
| Correctas | 12 de 24 | 17 de 24 | 14 de 24 |
| Incidentes con 3 de 3 correctas | 4 de 8 | 4 de 8 | 2 de 8 |

La última fila mide la consistencia entre repeticiones, lo que se conoce como [pass^k](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents).

### Hallazgos

1. **El fallo principal es concreto.** En el par A no queda ningún span de base de datos. Aun así, el agente marca `postgres.slow_query` como `ruled_out` en 11 de las 12 ejecuciones de dev-1 y dev-2. El prompt lo prohíbe expresamente.
2. **La métrica de citas no detecta ese fallo.** Da 130 de 133 y 119 de 121, pero solo comprueba que la consulta exista y devuelva filas. No comprueba que respalde la afirmación.
3. **El contrato acepta contradicciones.** En una ejecución de dev-2 (`inc-58d2`), `orders.memory_pressure` aparece como causa raíz y a la vez como `ruled_out`. Una regla en código lo habría devuelto al modelo.
4. **El gate está al límite del ruido.** Al comparar dev-1 con dev-2 pasa justo en el umbral: 3 correctas menos, con el mismo agente.
5. **El versionado tiene un hueco.** `promptVersion` cubre los prompts y las tools, pero no `graph.py`, `limits.py` ni `model.py`. Un cambio en el bucle no impediría usar `--resume`.

### Desajustes entre SPEC.md y el código

- `list_signals` no devuelve el id de consulta que promete la spec.
- Se reservan 3 llamadas para concluir, no 2.
- La descripción de `run_esql` no explica cómo comprobar ausencias con `COUNT(*)`.

## Camino a producción

El grafo del agente se mantiene. Cambian la entrada, el acceso a los datos y la operación. La SPEC deja producción fuera de la V1, así que esto es una propuesta.

```mermaid
flowchart TB
  alert["Alerta"] --> webhook["Webhook"]
  webhook --> queue["Cola con deduplicación"]
  queue --> worker["Worker: mismo grafo"]
  worker <--> state[("Checkpoints")]
  worker <--> gateway["Gateway de modelos: cuota, coste y fallback"]
  worker <--> mcp["Servicio MCP de solo lectura"]
  mcp --> telemetry[("Telemetría")]
  mcp --> context["Deploys, topología y runbooks"]
  worker --> output["Slack o ticket con evidencias"]
  output --> oncall["Persona de guardia"]
  oncall -->|"feedback"| evals["Nuevos casos de evaluación"]
  evals -->|"gate"| release["Nueva versión del agente"]
  release --> worker
```

### Qué habría que cambiar

| Hoy | En producción |
|---|---|
| CLI, un incidente cada vez | Cola con deduplicación, reintentos y [checkpointer de LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence) |
| Índices separados por incidente | Datos compartidos: limitar por servicio y ventana temporal en la tool y en Elasticsearch |
| 6 causas fijas en contrato y prompt | Catálogo por servicio y opción "otra causa"; aquí encajan los runbooks con RAG |
| Capa gratuita de Gemini | Capa de pago: en la gratuita, [Google usa los datos para mejorar sus productos](https://ai.google.dev/gemini-api/docs/pricing) |
| Cuota en un fichero local | Limitador compartido; el fichero no es seguro con varios workers |
| Telemetría sintética | Ocultar datos personales y tratar los logs como texto no fiable (prompt injection) |
| Trazas con tokens y tools | Añadir veredicto, versión, errores y coste, con alertas |

### Coste y latencia

Cada investigación costaría unos $0,04 en la capa de pago, o unos $42 al día con 1.000 alertas. El cálculo usa la media de dev-1 y dev-2, unos 107.000 tokens de entrada y 4.000 de salida, con el [precio de Gemini 3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/pricing): $0,30 y $2,50 por millón.

La duración mediana fue de 31 segundos en dev-1 y 19 en dev-2, sin contar las esperas por cuota. El coste no es el obstáculo; la fiabilidad sí.

### Despliegue por fases

1. **Offline:** incidentes reales ya resueltos, etiquetados por quienes los atendieron.
2. **Shadow:** investiga alertas reales, pero solo lo ve el equipo del agente.
3. **Asistente:** publica hipótesis y evidencias; decide la persona de guardia.
4. **Remediación automática:** fuera de alcance, y solo con aprobación humana.

Con 4 o 5 falsas confirmaciones de cada 24, el agente no debería pasar de shadow.

### Cómo lo hacen otros

- [Datadog](https://www.datadoghq.com/blog/building-bits-ai-sre.md) evalúa con incidentes reales y un LLM juez alineado con criterio humano.
- [PagerDuty](https://www.pagerduty.com/eng/inside-pagerdutys-sre-agent-how-we-built-deep-incident-investigation/) pasó de un agente único a un coordinador con subagentes cuando el contexto creció demasiado. Un agente único es adecuado para dos servicios; el tamaño del contexto es el límite a vigilar.

## Qué revisar al terminar la V1

Estos puntos dependen del commit analizado y pueden haber cambiado.

- [ ] Actualizar la tabla de resultados con dev-3, el baseline y el held-out
- [ ] Comprobar si el agente sigue descartando `postgres.slow_query` sin spans de base de datos
- [ ] Decidir si el contrato debe rechazar causas raíz que no estén marcadas como `supported`
- [ ] Ajustar los umbrales del gate a la variación medida entre evaluaciones
- [ ] Decidir si `promptVersion` debe cubrir también el código del bucle
- [ ] Alinear SPEC.md y el código en los tres desajustes
- [ ] Recalcular el coste si cambia el modelo, el nivel de razonamiento o el precio

## Fuentes

- [Repositorio de Sona Agent en el commit analizado](https://github.com/danisanga/sona-agent/tree/f0a4da9c42b510c95b3873e536e3f8bd98bbff8d)
- [What 1,000+ Job Descriptions Reveal About the AI Engineer Role in 2026](https://alexeyondata.substack.com/p/what-1000-job-descriptions-reveal)
- [Anthropic: Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- [Google: precios de la API de Gemini](https://ai.google.dev/gemini-api/docs/pricing)
- [LangGraph: Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [Datadog: Building Bits AI SRE](https://www.datadoghq.com/blog/building-bits-ai-sre.md)
- [PagerDuty: Inside PagerDuty's SRE Agent](https://www.pagerduty.com/eng/inside-pagerdutys-sre-agent-how-we-built-deep-incident-investigation/)
