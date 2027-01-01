# Control TC

App de escritorio para gestión personal de tarjetas de crédito. Soporta múltiples bancos con motores de cálculo diferenciados, extractos mensuales, amortización de avances y diferidas, bolsillo, deudas de terceros, un **Asistente de Conciliación de Extractos con IA**, y actualizaciones automáticas desde GitHub Releases.

---

## Bancos Soportados

| Banco                  | Franquicia        | Compras                             | Intereses INTL en COP                                  | Diferidas             | Extracto                | Tasas automáticas |
|------------------------|-------------------|-------------------------------------|--------------------------------------------------------|-----------------------|-------------------------|-------------------|
| Bancolombia            | Visa              | 1-de-1 sin intereses corrientes     | **Sí** — flag `es_internacional` cobra interés mensual | Configurable por tarjeta: difiere cuota 1→2, o cobra desde cuota 1 | COP único               | Web scraping      |
| Bancolombia            | Mastercard, Amex  | 1-de-1 sin intereses corrientes     | N/A — extracto dual separa USD                          | Igual que Visa Bancolombia | Dual COP/USD            | Web scraping      |
| Nu Colombia            | Mastercard        | 1-de-1 sin intereses corrientes     | No aplicado (sin extracto reconciliado)                 | Cuota 1 sin intereses | COP único               | PDF oficial       |
| RappiCard (Davivienda) | Visa              | 1-de-1 COP sin intereses corrientes | No aplicado (sin extracto reconciliado)                 | Interés desde cuota 1 | COP único               | PDF               |

> **Nota intereses internacionales (INTL):** la lógica de cobro de intereses sobre compras intl pagadas en COP (procesadores como Apple, Rappi, MercadoPago) está validada únicamente con extracto real de **Bancolombia Visa**. Para otras franquicias o bancos se omite hasta tener evidencia de extracto.

---

## Funcionalidades

- **Multi-banco y multi-tarjeta** — motor de cálculo diferenciado por banco y franquicia, tasas MV independientes por tarjeta
- **Bimonetario (COP/USD)** — deuda nativa en dólares para Mastercard/Amex Bancolombia (extracto dual: saldar la porción COP y la USD por separado), bolsillo en USD, y TRM diaria automática del Banco de la República (datos.gov.co) como tasa por defecto y para estimar el cupo usado en COP
- **Compras** — COP y USD, bolsillo (total o parcial), dividir entre personas; flag `Compra internacional` para las compras que el banco cobra con tasa (en la Visa de Bancolombia, por ejemplo Apple o Disney; las de Rappi o las pagadas por Mercado Pago las imprime al 0%: son nacionales). El formulario sugiere el flag según la clasificación MÁS RECIENTE del comercio, así que corregir una compra deja de propagar el error; registro USD opcional. Una compra dividida puede convertirse de vuelta a **100% personal** (fusiona las partes; protege el dinero ya reembolsado por terceros con doble confirmación). Al registrar una compra o un avance, debajo de la fecha hay tres atajos —**Hoy**, **Ayer** y **Anteayer**— que la rellenan y quedan marcados cuando coinciden con ella. Dentro de cada día la tabla sigue el orden de registro (la más nueva arriba): editar una compra no la cambia de lugar, y las flechas de cada fila fijan un orden manual que manda sobre ese; lo que llegue después a un día ya ordenado con flechas (una compra nueva o una traída de otra fecha) entra arriba
- **Intereses internacionales (INTL)** — cálculo automático de intereses corrientes sobre compras marcadas como `es_internacional` en tarjetas que aplican (hoy: Bancolombia Visa). Desglose en cards "Deuda Personal" (porción propia) y "Me Deben Corte" (porción de terceros). En compras divididas, cada parte recibe su porción proporcional del interés. Cada compra puede **congelar la tasa exacta del extracto** (`tasa_intl`): así su interés no se reescribe si la tasa de la tarjeta cambia después; las compras nuevas la congelan automáticamente al registrarse y una columna "Tasa" muestra la de cada compra
- **Avances** — tabla de amortización completa, abonos a capital con redistribución cronológica
- **Interés sobre saldo diario (Bancolombia)** — la cuota que el banco factura en un corte sigue devengando interés hasta el **día en que se paga el extracto** (no hasta el corte): pagar antes cuesta menos y la app lo refleja con la fecha real del pago, o con la fecha límite si aún no se ha pagado. La **última cuota** de un plan lo cobra el mes siguiente, cuando el plan ya terminó, y la app también lo suma ahí. Calibrado contra el cargo "Intereses corrientes" de extractos reales
- **Reglas de interés medidas por banco (v7.2)** — desde los extractos de diciembre de 2026, la Visa de Bancolombia (10 extractos seguidos) y la RappiCard (15) se calculan con lo que se midió en ellos: cada plan paga la **menor** entre su tasa de origen y la publicada ese mes, los días van de corte a corte y el de la compra cuenta. En la Visa, el interés de una compra **internacional a una cuota** lo cobra el extracto siguiente y corre hasta el pago; si es de un tercero, lo debe él. En la RappiCard la cuota anterior genera interés hasta el día en que se paga, ese día incluido. Los meses anteriores conservan la cifra con que se pagaron
- **Cortes como los del banco (v7.2)** — en la Visa de Bancolombia, lo comprado **el mismo día del corte** entra en el extracto siguiente. En la RappiCard, si el 20 cae viernes o sábado el corte se adelanta al jueves anterior, y eso decide en qué extracto va cada compra
- **Diferidas** — amortización a X cuotas con badge de progreso (1/3, 2/3…), diferidas divididas, bolsillo per-cuota (cada cuota guarda monto apartado independiente). Dividir una compra en cuotas de distinto monto conserva su **nombre comercial** en cada parte; el número de la cuota va en sus notas y el Resumen lo muestra debajo del nombre. Las diferidas registradas **sin compra** (como las de RappiCard) guardan su bolsillo aparte; al sellar el mes se libera igual que el de las compras personales (el reembolso de un tercero nunca se toca: es su registro de deuda). Al convertir una compra a cuotas, el plan nace con la **tasa del mes de la compra**, no con la vigente de la tarjeta (el banco fija la tasa de un plan en su mes de origen). Un **abono a capital** (uno propio o uno que aplicó el banco) no se factura: la cuota de ese mes queda igual, el saldo baja y el plan se acorta conservando la cuota; el detalle del plan en Diferidas lo muestra en una columna y una franja "Abonos a capital", igual que el de los avances
- **Reprogramación de saldo ("Sellar y Renacer")** — antes de confirmar, un comparador simula varios números de cuotas y muestra cuota por cuota la fecha límite, el capital, el interés (con el aplazado de la cuota 1), el total y el pago mínimo de la tarjeta ese mes. Es la misma reprogramación ejecutada sobre una copia en memoria: no escribe nada y lo que enseña es lo que se aplica. Avisa cuando el reparto del capital no está respaldado por un extracto. Además, cuando el banco cambia el plan de cuotas de una compra que ya facturó algunas (ej. de 12 a 2), la app sella las cuotas ya facturadas como registros congelados —el extracto pasado nunca se reescribe— y el saldo vivo renace con el plan nuevo. Cada cuota sellada conserva el nombre de la compra, sin sufijo; su número ("Cuota 1/3") va en las notas. El capital se conserva al peso (la deuda y el cupo no cambian; solo se recalcula el interés al haber menos cuotas). Toda deuda que nace de una reprogramación vive en Diferidas, incluso si queda una sola cuota, etiquetada según el plan del banco ("Cuota 2/2"). El plan reprogramado puede llevar **cuotas de distinto tamaño**: al reducir el número de cuotas el banco no re-amortiza uniforme —conserva la cuota base del plan original y comprime lo que falta en la **siguiente cuota a facturar** (por ejemplo: 4×$11.525 → $11.525 / $23.050 / $11.525)—, y la reprogramación puede declararse efectiva en el **ciclo ya facturado** en vez del vigente, que es lo que corresponde al conciliar un extracto que siempre llega después de su corte. Ambas cosas se declaran **desde la interfaz**: el formulario de reprogramar tiene campo para el plan original (vacío = reparto uniforme) y para el ciclo efectivo, y la conciliación IA los manda sola — con el capital que factura el extracto, el backend **deduce** el plan original probando planes hasta reproducir esa cifra exacta. El interés que la cuota 1 dejó **aplazado** (Bancolombia difiere el de la cuota 1 a la cuota 2) no se pierde al reprogramar: lo cobra la primera cuota del plan nuevo, igual que el banco, junto con lo que devenga la última cuota sellada hasta que se paga. Reprogramar otra vez un plan ya reprogramado conserva la numeración del banco ("Cuota 2/2") y descarta el calendario irregular anterior. Un plan con **abonos a capital** no se reprograma (el backend lo rechaza): el botón "Reprogramar saldo restante" aparece desactivado, en la fila y en el detalle, con ese motivo al pasar el ratón
- **Extractos** — auto-generados mensualmente, pago mínimo y total calculados, historial de pagos. **Fecha límite de pago** de Bancolombia Visa: corte + 17 días calendario, corrida al siguiente día hábil (fines de semana y festivos de Colombia: Ley Emiliani, Semana Santa y los que dependen de la Pascua). En la RappiCard no hay regla que la acierte: la app muestra corte + 10 días marcada como **Estimada**, que nunca se pasó de la real, hasta que se fija la del extracto. Los intereses internacionales se persisten al cerrar el extracto y permanecen fieles aunque cambien las compras o tasas después
- **Reversos (v7.1)** — "Reversar" en una compra pregunta cuánto devolvió el banco (por defecto, todo): el reverso puede ser **total o parcial**. El cargo se queda en su mes, porque el banco lo factura igual, y lo devuelto nace como un crédito que rebaja el pago mínimo del **mes anterior** si aún no está pagado, o el del mes de la compra si ya lo está; vale igual para compras personales y de terceros. En una compra personal el bolsillo se recorta a lo que queda; en una de tercero, si ya había reembolsado, el excedente queda como saldo a favor suyo y, si no, sigue debiendo solo la diferencia (en Terceros y en "Me deben"). Una compra reversada en parte lleva el estado "Reverso parcial" y Mis compras cuenta lo que no se devolvió. El crédito resta de la deuda de la tarjeta hasta que se paga su mes destino; después ya está usado y no se descuenta otra vez
- **Asistente de Conciliación con IA** — subís el PDF del extracto y la app lo contrasta con tus movimientos: explica por qué el pago mínimo del banco difiere del de la app y detecta discrepancias (compras faltantes, montos o clasificación). Proveedor configurable — OpenAI, Anthropic (Claude), Google Gemini o DeepSeek — con la API key del usuario cifrada localmente (`safeStorage`, IPC puro, nunca en la BD), o modo Demo sin conexión. Redacta la PII del titular antes de enviar (perfil configurable), muestra una vista previa para confirmar, soporta PDFs con contraseña (sin OCR), filtra el ruido (redondeos, divisiones, falsos positivos) y aplica las correcciones sugeridas con un clic vía los endpoints existentes (la IA solo propone, nunca escribe en la BD). Distingue una compra **anulada** por el banco (mismo número de autorización y misma fecha que el cargo: nunca entró a la facturación) de una **devolución/reverso** (otra autorización o fecha: el banco sí facturó y acreditó aparte), y puede aplicar la anulación con un clic. Una **compra que faltaba** se crea en el mes de **su fecha**, como una compra registrada a mano; solo se queda en el mes del extracto si su fecha cae a 5 días o menos del corte (desfase de corte: el banco la facturó en ese mes) o si el extracto no trae la fecha, y la confirmación dice en qué mes queda y por qué. Reconoce el reverso de un comercio aunque su nombre contenga la palabra "PAGO" (los de Mercado Pago, por ejemplo): solo trata como pago del usuario lo que **empieza** por ABONO o PAGO seguidos de un espacio (un "PAGO*COMERCIO" es una pasarela de pago, no un pago tuyo), o dice "SU PAGO" / "A FAVOR". Una reprogramación sobre un plan que **ya facturó cuotas** se aplica por "Sellar y Renacer" (las cuotas cobradas se sellan y solo el saldo vivo se reprograma), declarando como ciclo efectivo el del extracto que se está conciliando. La IA recibe **completo** el documento de reglas del banco (salvo sus secciones de consulta, que se nombran) y el interés de la app **desglosado por causa** (saldo por días, cuota facturada hasta el pago, interés aplazado de la cuota 1, arrastre de reprogramaciones, última cuota de planes terminados, intl); con eso explica la diferencia contra el cargo "Intereses corrientes" del extracto. Lo aritmético no se le deja al modelo: en la Visa de Bancolombia la app **lee ese cargo y calcula la diferencia** con su desglose, la **severidad** de cada discrepancia sale de su impacto en el pago mínimo (ALTA > $20.000, MEDIA $2.000–$20.000, BAJA < $2.000) y avisa las compras con la **fecha corrida un día junto al corte**. Lee también la **tasa que el banco imprime en cada línea**: si una compra que la app tiene como internacional sale al 0% (o al revés), lo avisa con su efecto en el interés y la corrige con un clic en todas sus partes; si el banco **cortó otro día**, el aviso de intereses descuenta esos días de periodo antes de explicar el resto; y si un **plan nuevo** tiene otra fecha en el banco, dice cuánto interés mueve el mes siguiente. Tres cruces más, también deterministas (v7.1): un **abono que el banco reversó** el mismo día ("REVERSION DE ABONO", típico de un débito automático que no pasó) no cuenta como pago —la app solo compara lo efectivo del día, avisa si el pago registrado incluye lo reversado y no propone registrar un pago inflado—; un crédito **menor que la compra** se reconoce como **reverso parcial** (con la misma autorización del cargo o el mismo comercio en los 120 días siguientes) y se aplica por lo devuelto, mientras que un crédito de comercio que no corresponde a ninguna compra se reporta en vez de perderse; y en la Visa de Bancolombia el **saldo pendiente de cada plan** (diferidas, planes divididos como su suma, y avances) se compara con el que imprime el extracto: una diferencia delata, por ejemplo, un abono a capital que aplicó el banco y la app no tiene, con el interés que mueve el mes siguiente. Las compras **ya reprogramadas** se comparan con el plan completo, como lo imprime el banco (valor original y "N de M"): si no llevan las mismas cuotas, la app lo dice y "Aplicar" deja el plan igual al del banco, con el total contado como él (las divididas y los planes con abonos solo se avisan). En la **RappiCard** (v7.2) lee los dos diseños de su extracto, el anterior y el de diciembre de 2026: cada compra a cuotas se compara con su **tasa**, su **saldo** y, en el diseño nuevo, el **interés del mes** impresos, sin fiarse del "1 de 2" (el banco reinicia ese conteo); un pago impreso sin signo menos no se propone como compra, y las fechas de corte y límite se toman del papel. La diferencia de **intereses** se muestra en **un solo renglón** aunque la IA la reparta en varios, con los días que contó cada uno; el aviso de que las diferencias explican el total sale de **sumar los renglones de la pantalla**, no de lo que diga el modelo; y la IA recibe el **pago del extracto anterior** ya registrado y la **fecha límite** corregida
- **Dashboard (rediseño v7)** — estilo minimalista: la **deuda total** como cifra principal con el % del cupo usado (umbrales 50 % / 80 % y aviso de **sobrecupo**) y una barra que la reparte en compras, diferidas y avances; **próximos pagos** ordenados por urgencia (vencido primero) con el total por pagar; **compras del ciclo** con las de los últimos seis ciclos en mini-barras; **intereses del mes** desglosados (las filas suman el total, incluida la última cuota de planes terminados); **me deben** por persona; y cada **tarjeta** con su medidor de cupo, disponible y próximo corte (su deuda es la misma que muestra al abrirla). Tooltips con mouse y con teclado. El diseño se aprobó primero como prototipo estático (`docs/prototipos/`)
- **Resumen de la tarjeta (rediseño v7)** — panel superior con deuda y cupo en una cifra, fechas y tasas en un panel, pago mínimo con su avance de abonos, intereses cuyas filas suman el total, deuda personal, bolsillo y **"Me deben" en una tabla** (persona, este corte, total). Un solo selector de ciclo, junto a "Datos del corte", gobierna esos datos y las tablas de movimientos
- **Tablas del corte (rediseño v7)** — barra Movimientos / Compras / Diferidas / Avances con lo que suma cada grupo; las acciones aparecen solo con el ratón sobre la fila y la amortización se despliega debajo de su fila, resaltando la cuota del ciclo que se está viendo. Una compra diferida sale en Compras solo en el ciclo en que se hizo y se cobra una sola vez en el total.
- **Pagos (rediseño v7)** — cuánto hay por pagar y de qué se compone, historial con puntualidad, y una línea de tiempo Pagados / Por pagar / Próximos con cada pago bajo su mes y el detalle desplegable. Un mes que todavía no ha cortado no se puede dar por pagado (también lo rechaza el servidor): al estar al día no se ofrece pagar el mes en curso, solo registrarle un abono desde Próximos, y cada pago se compara contra el mínimo recalculado en ese momento, no contra una cifra guardada.
- **Terceros (rediseño v7)** — lo que te deben con su avance y lo pendiente por mes; una fila por persona que despliega sus compras en una sola tabla, con el estado del banco y el del reembolso separados. Al entrar, todas las personas aparecen cerradas. Al desplegar una, y también en el recuadro "Por mes", el mes en curso va arriba, debajo los anteriores y al final las cuotas que aún no llegan; dentro de un mismo día las compras siguen el mismo orden que en Compras (incluido el de las flechas). El interés que genera la última cuota hasta que se paga (en Bancolombia lo cobra el corte siguiente) va como un renglón "Interés final" a cargo del tercero, en los planes que terminan desde diciembre de 2026. Lo que debe cada persona por una compra a cuotas sale de la **misma cuenta** que "Me deben" del Resumen (cuota por cuota, capital más interés, menos lo reembolsado): un plan ya pagado al banco solo se oculta cuando no queda nada por cobrar o está marcado "Recibido", así que un interés sin reembolsar no desaparece de Terceros.
- **Terceros** — tracking de deudas por persona, abonos parciales, intl interest atribuido al tercero correspondiente. Una compra de tercero se puede **reprogramar aunque esa persona ya haya reembolsado**: cada cuota sellada mantiene dos cuentas separadas —lo que el banco cobró y el reembolso ya recibido, con sus intereses—, así nunca se le vuelve a cobrar lo ya pagado y un reembolso parcial sigue debiendo el resto **con** su interés
- **Saldos a favor** — cuando un reverso del banco devuelve (toda o parte de) una compra que el tercero ya había reembolsado, cuando una reprogramación elimina cuotas que él ya había adelantado, o cuando se **anula** una compra que él ya había adelantado, ese dinero **no se aplica solo**: nace como crédito a su nombre, trazable hasta la compra de origen, para cruzarlo manualmente contra otra deuda suya (nunca entre personas distintas) o liquidarlo. Cada cruce queda en un ledger auditable y se puede deshacer
- **Historial (v7)** — línea de tiempo agrupada por día con el icono de cada acción, la tarjeta en su propia línea y la hora; "Ver más antiguos" agrega registros de 40 en 40 sin repetir
- **Configuración (v7)** — secciones de dos columnas: personas (acciones al pasar el ratón), tasas de los bancos (interruptor "Dirección oficial" por banco), asistente de IA, privacidad (palabras a ocultar como etiquetas), copia de seguridad y ubicación de la base de datos. Avisa "Cambios sin guardar" en bancos y privacidad
- **Avisos y diálogos (v7)** — notificaciones en una pastilla de color inverso con el icono como única señal (el error se cierra con su X y dura más; tipo neutro para confirmaciones), franja tenue de actualización (disponible, descargando con su progreso, lista para instalar), confirmaciones con el encabezado del modal base, título propio y un resumen de lo que se va a tocar (el rojo solo en lo que borra). Ninguna ventana se cierra con un clic fuera ni con Esc: solo con sus botones, y el tabulador no sale de ella mientras está abierta, pantalla de reinicio con su motivo y la ruta nueva, modal bloqueante de Bancolombia con un control por tarjeta que solo deja guardar con todas elegidas (y no se cierra si el guardado falla), bolsillo y saldo a favor de Terceros en el modal base
- **IA Asistente (v7)** — la conciliación en tres pasos visibles arriba (Documento · Revisión · Conciliación; un paso hecho se puede volver a abrir sin perder nada). Documento: zona para soltar el PDF y la contraseña en línea solo si el PDF la pide; "Leer extracto" es local. Revisión: resumen en cifras de lo leído (páginas, datos ocultos, reglas del banco) y de los movimientos con que se compara, el texto crudo plegado con lo oculto como etiqueta, el selector de modelo y "Analizar con IA" con el aviso de qué se envía y a quién; en curso, el botón gira y una barra avanza; un error del proveedor se muestra con su mensaje y "Intentar de nuevo". Conciliación: la diferencia del pago mínimo en grande con Extracto contra App en dos barras, y la lista de diferencias de mayor a menor impacto absoluto en el pago mínimo, cada una con su acción (confirmada en el modal base) y "Descartar" al pasar el ratón; lo resuelto queda en "Resueltas" (un descarte se puede deshacer). Fijar la cifra del extracto es el cierre: deshabilitado mientras quede un cambio que toque compras
- **Ventanas y formularios (v7)** — un solo modal base para todas las ventanas: velo con desenfoque, cabecera con título y contexto (tarjeta y ciclo), cuerpo que se desplaza y pie fijo con las acciones. Campos con borde tenue, el de dinero con su moneda, controles segmentados e interruptores. Al registrar una compra, "¿De quién es?" elige entre Mía, De otra persona o Dividida; en una dividida, "Asignar restante" reparte lo que falta entre las filas sin monto (todo a una, o en partes iguales entre varias) y la suma siempre cuadra con el valor. Registrar un pago, el abono a capital, el bolsillo de una compra, la fecha de pago, la tarjeta y los cambios de plan de una diferida usan las mismas piezas (filas de los paneles, avisos neutros con icono, etiquetas): ya no queda ningún estilo en línea fijo ni la paleta de colores anterior.
- **Calculadora (v7)** — simula un avance (24 cuotas, comisión opcional) o una compra a cuotas con la tasa y el día de corte de la tarjeta, usando el mismo motor y las reglas de su banco. Recalcula en vivo mientras escribes, sin botón. Muestra la cuota más alta (la primera suele ser menor porque cubre menos días), el total, los intereses y el plan de pagos por año. Si falta un dato, dice cuál. No guarda nada
- **Mis compras (v7)** — vista global de solo lectura con lo personal de todas las tarjetas activas, ciclo por ciclo: "Compras de este mes" (compras directas + la cuota de las diferidas hechas en el ciclo), "Cuotas de meses anteriores" y el total como impacto en el flujo de caja. Acordeón por tarjeta con su corte y los mismos subtotales. Sin terceros, avances, compras anuladas ni reversadas; los USD van aparte. Se abre desde la barra lateral o desde el panel "Compras del ciclo" del Dashboard
- **Proyecciones (rediseño v7)** — el mes en que la tarjeta queda libre de cuotas, de qué se compone lo que falta y lo que viene (próxima cuota, mayor alivio, cuota en un año); gráfica apilada de diferidas y avances, y tabla por año con lo que queda después de cada mes. El selector de 12, 24 o 36 meses solo recorta gráfica y tabla: la fecha se calcula siempre sobre el plan completo
- **Sistema** — tema oscuro (negro puro) y claro (blanco perla) con interruptor, tipografía Inter incluida en la app (sin depender de internet), backup y restauración de BD, mover BD a ubicación personalizada (iCloud, OneDrive…), historial de acciones
- **Novedades** — la versión que corre se ve en la cabecera, en todas las secciones; al hacer clic abre la ventana «Novedades», con los cambios de esa versión y de todas las anteriores. Sale sola una vez después de actualizar y se cierra solo con su botón. Los mismos textos están en [CHANGELOG.md](CHANGELOG.md), que se genera con `node verificacion/generar_changelog.js`. Para revisarlos sin esperar a una actualización: `npm start -- --novedades`
- **Boot protegido** — al abrir, una pantalla de carga busca actualizaciones (hasta 60s) **antes** de conectar la base de datos; si hay una nueva versión se instala primero, protegiendo tus datos de bugs en código viejo. Maneja sin-internet (vista offline con Continuar/Cerrar) y errores de descarga (cerrar o continuar bajo tu riesgo). **Diseño v7**: la marca y una barra fina sobre True Black o Blanco Perla, con el tema que eligió el usuario (la app lo guarda en `apariencia.json`, en la carpeta de datos de Electron, porque el arranque se dibuja antes que la app y no puede leer su localStorage); Inter va incrustada en la ventana. **Error grave**: si la base de datos no abre (unidad desconectada, archivo bloqueado o dañado) o el puerto 3500 está ocupado (otra copia abierta), el arranque lo dice con el detalle técnico para copiar y sale al cerrar, en vez de quedarse cargando

---

## Nota para usuarios de Mac

Al abrir la app por primera vez, macOS puede mostrar un mensaje diciendo que la app **"está dañada y no puede abrirse"**. Esto ocurre porque la app no tiene un certificado de Apple Developer (que cuesta $99/año), pero la app es completamente segura.

**Para solucionarlo, sigue estos pasos:**

1. **No** hagas clic en "Mover al basurero" — dale a **Cancelar**
2. Abre la app **Terminal** (puedes buscarla en Spotlight con `Cmd + Espacio` y escribir "Terminal")
3. Copia y pega el siguiente comando en la Terminal y presiona **Enter**:

```
xattr -cr /Applications/Control\ TC.app
```

4. Cierra la Terminal
5. Abre la app normalmente — ahora debería funcionar sin problemas

> Este paso solo es necesario **la primera vez** que instalas la app. Las actualizaciones posteriores no requieren repetirlo.

---

## Base de Datos

El esquema SQLite se crea y migra automáticamente al iniciar la app. La BD **no** está en el repositorio — cada usuario gestiona sus propios backups.

Ruta por defecto: `%APPDATA%\CreditCardManager\data.db` (Windows). La ubicación real se resuelve vía `db_location.json` en esa carpeta y puede apuntarse a un destino personalizado (Desktop, iCloud, OneDrive, etc.) desde la app.

---

## Estructura del Proyecto

```
├── desktop/
│   ├── main.js          # Proceso principal Electron: ventana, IPC handlers (incl. credenciales IA con safeStorage), auto-updater
│   └── preload.js       # Bridge seguro Electron ↔ frontend (contextBridge)
├── backend/
│   ├── app.js           # Factory createApp: monta Express y todas las rutas
│   ├── config/
│   │   └── db.js        # Paths de BD, initDb (schema + migraciones + syncData)
│   ├── engine/
│   │   ├── amortizacion.js  # Motores de cálculo: avances y diferidas (funciones puras)
│   │   └── extracto.js      # calcExtracto: pago mínimo y desglose por ciclo (punto único de verdad)
│   ├── helpers/
│   │   ├── dates.js     # Utilidades de fecha: hoyLocal, addMonths, daysBetween
│   │   ├── banco.js     # Detección banco/franquicia: esNuBank, nuOpts, isDualExtracto, aplicaIntInternacional
│   │   ├── bolsillo.js  # Liberación de bolsillo al abonar a capital (con guard de terceros)
│   │   ├── scraper.js   # Web scraping y extracción de texto PDF para tasas
│   │   └── log.js       # Factory de logAction y tjNombre (requiere DB)
│   ├── services/        # Asistente de IA
│   │   ├── pdfExtract.js   # Extracción de texto del PDF (pdfjs-dist; soporta contraseña, sin OCR)
│   │   ├── redactPII.js    # Ofuscación de PII del titular antes de enviar a la IA
│   │   ├── movimientos.js  # Arma el JSON de movimientos del ciclo (reusa engine/extracto.js)
│   │   └── aiProvider.js   # Adaptador agnóstico: OpenAI, Anthropic, Gemini, DeepSeek, Demo
│   └── routes/
│       ├── config.js        # GET/PUT /api/config
│       ├── tarjetas.js      # CRUD /api/tarjetas + actualizar-tasas
│       ├── personas.js      # CRUD /api/personas
│       ├── compras.js       # CRUD /api/compras + bolsillo
│       ├── avances.js       # CRUD /api/avances + abonos
│       ├── abonos.js        # PUT/DELETE /api/abonos/:id
│       ├── diferidas.js     # CRUD /api/diferidas
│       ├── pagos.js         # CRUD /api/pagos (con lógica de reversión)
│       ├── extractos.js     # /api/extractos + pagar (usa engine/extracto.js)
│       ├── abonoCapital.js  # /api/abono-capital (preview + apply)
│       ├── terceros.js      # /api/terceros (toggle + abonar)
│       ├── dashboard.js     # /api/dashboard
│       ├── proyecciones.js  # /api/proyecciones
│       ├── ia.js            # /api/ia: Asistente de Conciliación (extraer + analizar)
│       └── misc.js          # /api/backup, /api/log, /api/sync, /api/scrape-tasas
├── public/
│   ├── index.html       # Cabecera, estilos (paleta v7) y orden de carga de los scripts
│   ├── js/              # La UI en React 18 UMD: scripts clásicos, sin build step
│   ├── fonts/           # Tipografía Inter (licencia OFL), incluida para no depender de internet
│   └── vendor/          # React 18.3.1 y ReactDOM (licencia MIT), incluidos para arrancar sin internet
├── build/
│   ├── icon.ico         # Icono Windows
│   └── icon.png         # Icono general (Mac y otros)
└── .github/
    └── workflows/
        └── build.yml    # CI/CD: compila y publica releases en GitHub
```

---

## Desarrollo Local

```bash
# Instalar dependencias (una sola vez)
npm install

# Ejecutar en desarrollo
npm start          # Electron completo
npm run dev        # Electron con DevTools abiertos
npm run server     # Solo el backend Express (para depurar sin Electron)
```

> Los instaladores **no** se crean localmente. Se lanzan desde **GitHub Actions → Build Instaladores → Run workflow**. El workflow compila para Windows (NSIS) y Mac (DMG + ZIP) y publica el release automáticamente.

---

## Stack Tecnológico

| Componente     | Tecnología                                                        |
|----------------|-------------------------------------------------------------------|
| Escritorio     | Electron 33                                                       |
| Backend        | Express 4 (local en `127.0.0.1:3500`)                            |
| Base de datos  | SQLite via `better-sqlite3`                                       |
| Frontend       | React 18.3.1 UMD, incluido en `public/vendor/` (sin build step: `public/index.html` + `public/js/`) |
| Tipografía     | Inter variable (OFL 1.1), local en `public/fonts/`                |
| Lectura de PDF | pdfjs-dist (extracción de texto, soporta contraseña; sin OCR)     |
| Asistente IA   | OpenAI · Anthropic · Google Gemini · DeepSeek (fetch nativo, sin SDKs) + modo Demo |
| Instalador Win | NSIS (electron-builder)                                           |
| Instalador Mac | DMG + ZIP (electron-builder)                                      |
| Auto-update    | electron-updater + GitHub Releases                                |
| CI/CD          | GitHub Actions (`.github/workflows/build.yml`)                    |
