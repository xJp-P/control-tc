// public/js/changelog.js — Textos de la ventana "Novedades" (public/js/novedades.js), version por version.
//
// De la mas nueva a la primera. Cada version es una lista de secciones: [subtitulo, parrafo, parrafo...].
// Reglas (las comprueba el detector F39): subtitulos de 32 caracteres como mucho y parrafos de 300;
// pensados para quien usa la app, sin tecnicismos, exclamaciones, emojis ni datos reales de nadie.
//
// CADA VEZ QUE SUBE LA VERSION hay que escribir aqui sus novedades y despues regenerar CHANGELOG.md,
// que lleva exactamente las mismas versiones y textos: node verificacion/generar_changelog.js
//
// Se carga como script CLASICO, sin modulos: `const CHANGELOG` vive en el mismo ambito lexico global que
// el resto del codigo. No declarar este mismo nombre en ningun otro archivo: la redeclaracion es un
// SyntaxError que anula el archivo ENTERO, no solo la linea.
const CHANGELOG = {
  '7.2.0': [
    ['Novedades de cada versión', 'Arriba a la derecha aparece la versión de la app. Haz clic en ella para leer los cambios de esta versión y de todas las anteriores. La ventana se abre sola una vez después de actualizar.'],
    ['Intereses como en el banco', 'En la Visa de Bancolombia y en la RappiCard, el interés se calcula con las reglas que salen de sus extractos: los días entre cortes, la tasa más baja entre la de la compra y la del mes, y la cuota anterior hasta el día en que la pagas.', 'En la Visa, el interés de una compra internacional a una cuota llega en el extracto siguiente y corre hasta que pagas. Si la compra es de otra persona, se suma a lo que te debe.', 'Rige desde los extractos de diciembre de 2026. Los meses anteriores no cambian.'],
    ['Cortes como los del banco', 'En la Visa de Bancolombia, lo que compras el mismo día del corte queda en el extracto siguiente. Antes quedaba en el que cierra y había que moverlo a mano.', 'En la RappiCard, cuando el 20 cae viernes o sábado el corte se adelanta al jueves. La app ya lo tiene en cuenta para saber en qué extracto va cada compra.'],
    ['Extractos de RappiCard', 'El asistente de IA vuelve a leer los extractos de RappiCard, que en diciembre cambiaron de diseño. Reconoce el nuevo y el anterior: pago mínimo, fechas, pagos, devoluciones y cada compra.', 'De cada compra a cuotas compara la tasa y lo que falta por pagar con lo impreso; con el diseño nuevo, también el interés del mes. Si algo no coincide, te dice en cuál compra y cuánto es.', 'Si RappiCard vuelve a contar las cuotas desde uno (una compra a 3 cuotas sale como "1 de 2"), la app sabe que es la misma compra y no propone cambiarle las cuotas.'],
    ['Pagos y fecha límite', 'Los pagos que haces a la RappiCard ya no se confunden con una compra que falta por registrar.', 'La fecha límite de la RappiCard se toma del extracto, porque el banco da entre 10 y 15 días según el mes. Mientras no lo concilies verás la más temprana, a 10 días del corte, con la marca "Estimada".', 'El asistente tiene en cuenta si ya registraste el pago anterior y si corregiste la fecha límite.'],
    ['Diferencias mejor explicadas', 'La diferencia de intereses sale en un solo renglón, con los días que contó el banco, los que contó la app y la fecha en que cortó cada uno.', 'Cuando el asistente dice que las diferencias explican todo lo que falta, es porque la app sumó los renglones que ves. Si falta o sobra algo, dice cuánto. Cada valor aclara si está de más o de menos en la app.', 'Si una diferencia la cobra el extracto siguiente, el asistente dice a qué mes afecta. Y los botones largos ya no tapan el monto.'],
    ['Compras con otras cuotas', 'En la Visa de Bancolombia, el asistente ya compara también las compras a las que les cambiaste las cuotas. Si el banco quedó con otro plan, "Aplicar" lo deja igual en la app.', 'Al reprogramar otra vez una compra, el total de cuotas incluye las que ya te cobraron, como lo cuenta el banco.', 'En las compras divididas y en los planes con abonos a capital solo avisa: esas cuotas se revisan a mano.'],
    ['Modelos de IA al día', 'La lista de modelos se actualizó con lo que hoy ofrecen OpenAI, Claude, Gemini y DeepSeek. Salieron los que ya se apagaron o se apagan en enero de 2027; si usabas uno de esos, elige otro en Configuración.', 'Si la IA deja la respuesta a medias, se niega a responder o el modelo que elegiste ya no existe, el asistente lo dice y sugiere qué hacer.'],
    ['Ventanas que no se cierran solas', 'Las preguntas de confirmación ya no se cierran al hacer clic afuera, ni al seleccionar un texto y soltar el ratón fuera de la ventana. Como las demás ventanas, solo las cierran sus botones.', 'Con el teclado tampoco se sale de una ventana abierta: el tabulador recorre solo lo que hay dentro. Y al crear una tarjeta, los avisos ya no quedan tapados por el formulario.'],
  ],
  '7.1.4': [
    ['Compara antes de reprogramar', 'Al cambiar las cuotas de una compra puedes comparar varias opciones y ver cada cuota con su fecha límite, capital, interés y total, y en cuánto quedaría el pago mínimo de ese mes.', 'También ves cuánto falta por pagar y cuánto interés ahorras. Mirar no cambia nada: solo se aplica cuando confirmas.', 'La primera cuota nueva incluye el interés que el banco aplaza de la cuota 1, y lo dice. Un aviso aparece cuando el reparto aún no está confirmado con tus extractos.'],
    ['Interés final de un tercero', 'La última cuota genera interés hasta que la pagas y el banco lo cobra un mes después. En las compras de otra persona ese interés no se le sumaba a nadie; ahora sale como un renglón propio en Terceros.', 'Aplica a los planes que terminan desde diciembre de 2026. Los que ya habían terminado no cambian.'],
    ['Planes más largos', 'Si alargabas un plan, por ejemplo de 12 a 18 cuotas, la app lo dejaba en 12. Ya queda con las cuotas que elegiste.'],
  ],
  '7.1.3': [
    ['Lo último queda arriba', 'Si ordenabas un día con las flechas y después registrabas otra compra de ese día, la nueva caía al final. Ahora entra arriba, y lo que ya habías ordenado se queda como lo dejaste.', 'Lo mismo pasa cuando le cambias la fecha a una compra y la llevas a un día que ya habías ordenado.'],
    ['Terceros en el mismo orden', 'Las compras de un mismo día van igual que en Compras: la última que registraste arriba y, si las ordenaste con las flechas, ese orden.', 'Al abrir a una persona, primero va el mes actual, debajo los anteriores y al final las cuotas que vienen. El recuadro "Por mes" sigue el mismo orden.'],
  ],
  '7.1.2': [
    ['Fechas rápidas', 'Al registrar una compra o un avance hay tres botones debajo de la fecha: Hoy, Ayer y Anteayer. Queda marcado el que coincide con la fecha escrita.'],
    ['Editar no mueve la compra', 'Al corregir una compra, saltaba al primer lugar de su día. Ahora conserva su sitio: dentro de cada día manda el orden en que las registraste o el que les diste con las flechas.', 'Lo mismo al convertir una compra en dividida: sus partes quedan donde estaba la original.'],
  ],
  '7.1.1': [
    ['La misma deuda en todas partes', 'Lo que te debe un tercero se calcula igual en el Resumen y en Terceros, cuota por cuota. Una compra solo se oculta cuando no queda nada por cobrar o la marcas como "Recibido".', 'Al entrar a Terceros, todas las personas aparecen cerradas: despliega solo la que quieras ver.'],
    ['Nombres de compra limpios', 'Las cuotas que salen de reprogramar un plan o de dividir una compra conservan el nombre original, sin "(cuota 1/3)" al final. El número de la cuota se ve debajo del nombre.'],
    ['Compras creadas con la IA', 'Al crear una compra que faltaba, el asistente la registra en el mes de su fecha y no siempre en el del extracto. La ventana de confirmación dice en qué mes queda y por qué.', 'Solo la deja en el mes del extracto si su fecha está a 5 días o menos del corte o si el extracto no trae la fecha.'],
  ],
  '7.1.0': [
    ['Devoluciones parciales', 'Cuando el banco devuelve solo una parte de una compra, "Reversar" pregunta cuánto devolvió. El resto sigue contando como gasto tuyo o como deuda del tercero, y la compra queda marcada como "Reverso parcial".', 'Lo devuelto rebaja el pago del mes anterior si aún no lo has pagado, o el del mes de la compra si ya lo pagaste.', 'En las compras de terceros, si la persona ya te había pagado, lo que sobra queda a su favor. Si no, sigue debiendo solo la diferencia.'],
    ['Deuda sin doble descuento', 'La deuda de la tarjeta ya no descuenta dos veces una devolución. Si tenías devoluciones antiguas, la deuda total puede subir en esa cantidad: es la cifra correcta.'],
    ['Abonos a capital', 'Un abono a una compra a cuotas ya no se suma a la cuota del mes: baja el saldo y acorta el plan, como lo hace el banco. En Diferidas, cada plan muestra sus abonos y su saldo real.', 'Los planes con abonos a capital no se pueden reprogramar, y el botón explica por qué.'],
    ['Pagar solo lo que ya cortó', 'El botón de pago aparece cuando hay un extracto cortado por pagar. Al mes en curso solo se le puede registrar un abono, desde Próximos.', 'Al pagar, la app compara con el pago mínimo calculado en ese momento, así que lo que anuncia el botón es lo que pasa.'],
    ['El asistente revisa mejor', 'Reconoce los pagos que el banco reversó el mismo día, las devoluciones parciales y los créditos de un comercio que no corresponden a ninguna compra tuya.', 'En la Visa de Bancolombia compara el saldo pendiente de cada plan y de cada avance con el impreso en el extracto.', 'Una devolución de un comercio cuyo nombre empieza por "PAGO*" ya no se confunde con un pago tuyo.'],
  ],
  '7.0.0': [
    ['Un diseño nuevo', 'Toda la app estrena un estilo más limpio, con un tema oscuro en negro puro, uno claro en blanco perla y una letra pensada para leer cifras. El tema se cambia arriba a la derecha.', 'Las ventanas y los formularios comparten el mismo diseño, con los botones siempre a la vista. Los avisos son más discretos, y los de error se pueden cerrar y duran más.'],
    ['Dashboard', 'La cifra grande es tu deuda total, con el porcentaje del cupo que usas y su reparto en compras, diferidas y avances. Los próximos pagos van ordenados por urgencia.', 'Puedes comparar las compras de tus últimos seis ciclos. Cada tarjeta muestra cuánto de su cupo usas, su disponible y su próximo corte.', 'La deuda junto a cada tarjeta en la barra lateral ya es la misma que ves al abrirla.'],
    ['Mis compras', 'Una vista nueva reúne lo tuyo de todas las tarjetas, sin terceros ni avances: lo que gastaste este mes, las cuotas de meses anteriores y el total.'],
    ['Resumen de cada tarjeta', 'Deuda y cupo van juntos, y "Me deben" es una sola tabla con lo de este corte y el total. La fecha límite dice su estado en palabras.', 'En las tablas, los botones aparecen al pasar el ratón y la amortización se abre debajo de su compra. Una compra diferida sale en Compras solo el mes en que la hiciste.'],
    ['Pagos y Terceros', 'En Pagos, una línea de tiempo muestra lo pagado, lo que está por pagar y lo próximo, con cada pago debajo de su mes.', 'En Terceros hay una fila por persona con su avance de reembolso. Al abrirla ves sus compras por mes, con lo del banco y lo reembolsado en columnas separadas.'],
    ['Proyecciones', 'Muestra en qué mes quedas libre de cuotas, cuánto falta y qué viene, con una gráfica por mes. Se corrigió la fecha final, que cambiaba según el rango elegido, y un error de los días 29, 30 y 31.'],
    ['Calculadora', 'El resultado se actualiza mientras escribes y destaca la cuota más alta. Si falta un dato, dice cuál.'],
    ['Compras divididas', '"Asignar restante" reparte lo que falta entre las filas sin monto, para que la suma cuadre con el valor de la compra.'],
    ['Asistente de IA', 'La conciliación va en tres pasos: Documento, Revisión y Conciliación. Leer el extracto se hace en tu equipo; solo al analizar se envían datos, y un aviso dice cuáles y a quién.', 'Las diferencias se ordenan por cuánto mueven el pago mínimo. La cifra del extracto se fija al final, cuando la lista queda resuelta.'],
    ['Historial y Configuración', 'El historial se lee como una línea de tiempo por día. La configuración tiene seis secciones y avisa si hay cambios sin guardar.'],
    ['Arranque sin internet', 'La app ya abre sin conexión. La pantalla de arranque usa tu tema y, si la base de datos no se puede abrir, lo dice en vez de quedarse cargando.'],
  ],
  '6.8.0': [
    ['Compras nacionales al 0 %', 'El asistente detecta las compras que el banco cobra al 0 % y la app tenía como internacionales, o al revés. Dice cuánto interés sobra o falta y las corrige con un clic, en todas sus partes si están divididas.', 'La sugerencia de "compra internacional" sigue tu última corrección: basta corregir una compra para que deje de aparecer en ese comercio.'],
    ['Intereses del extracto', 'Si el banco corta un día antes o después, el aviso de intereses lo descuenta antes de explicar el resto.', 'También explica que un abono antes de la fecha límite baja el interés solo en parte.', 'Si la app y el banco fechan distinto un plan nuevo, el asistente dice cuánto interés mueve esa diferencia el mes siguiente.'],
    ['Avisos menos alarmantes', 'Una devolución que ya aplicaste aparece como aviso menor y no como alerta.'],
  ],
  '6.7.0': [
    ['Reglas completas del banco', 'El asistente recibía recortadas las reglas de cada tarjeta. Ahora las lee completas: cómo se calcula el pago mínimo, cuál es la fecha límite y cómo se generan los intereses.'],
    ['Intereses por causa', 'La diferencia de intereses con el banco se explica por partes: saldo, cuota facturada hasta el pago, interés aplazado, reprogramaciones y última cuota.', 'En la Visa de Bancolombia esa cuenta la hace la app, no la IA, y sale en un aviso propio.'],
    ['Gravedad según el monto', 'Cada diferencia es alta si mueve el pago mínimo en más de $20.000, media entre $2.000 y $20.000, y baja por debajo.', 'El asistente avisa si la fecha de una compra difiere en un día de la del banco junto al corte, porque ahí un día la cambia de mes.'],
    ['Bolsillo de la RappiCard', 'Al cerrar un mes se libera lo apartado para sus cuotas, igual que en Bancolombia. Antes se seguía sumando en los meses siguientes.', 'Lo que te reembolsó un tercero no se toca: es el registro de lo que ya te pagó.'],
  ],
  '6.6.0': [
    ['Intereses de Bancolombia', 'La cuota facturada genera interés hasta el día en que pagas el extracto, y la app ya lo cuenta. Si pagas pocos días después del corte, el interés del mes siguiente baja.', 'La última cuota de un plan también genera ese interés y el banco lo cobra el mes siguiente. El pago mínimo ya lo incluye.', 'Al reprogramar un plan ya no se pierde el interés de la primera cuota: se cobra en la primera del plan nuevo, como lo hace el banco.'],
    ['Fecha límite de la Visa', 'En la Visa de Bancolombia, la fecha límite es el corte más 17 días y pasa al siguiente día hábil si cae en fin de semana o festivo. La app ya conoce los festivos de Colombia.'],
    ['Cuotas y tasas', 'Al convertir una compra a cuotas, el plan usa la tasa del mes de la compra.', 'Si vuelves a reprogramar un plan, se descarta el reparto anterior y la numeración sigue siendo la del banco.'],
    ['Devoluciones de Mercado Pago', 'El asistente ya reconoce las devoluciones de esos comercios, que antes confundía con un pago tuyo.'],
  ],
  '6.5.0': [
    ['Aplicar la reprogramación', 'Ya puedes aplicar la reprogramación que sugiere el asistente aunque el plan tenga cuotas cobradas. Esas cuotas se conservan y solo cambia el saldo pendiente.', 'Se aplica en el mes del extracto que concilias, con el mismo reparto del banco. Antes de confirmar ves la compra, la cifra y el mes.'],
    ['Reprogramar a mano', 'El formulario pide dos datos más: las cuotas del plan original y el mes en que el banco hizo el cambio. Vienen llenos con lo más probable.', 'Si el saldo queda en dos o más cuotas, se conserva la cuota de siempre y lo que falta se junta en la primera. Para partes iguales, deja vacío el plan original.'],
    ['Compras anuladas', 'Una compra que el banco anuló ya no aparece como "Pagada", sino como "Anulada". Tampoco se suma a lo que te debe un tercero.'],
  ],
  '6.4.0': [
    ['Anular una compra', 'Si un comercio hace un cargo y lo anula el mismo día, el banco no lo cobra. Ahora puedes anularlo: deja de sumar a la deuda y a las cuotas, y la fila queda marcada para que recuerdes qué pasó.', 'Si era de un tercero y ya te había adelantado dinero, queda a su favor.'],
    ['Anulación o devolución', 'El asistente las distingue. Si el cobro y su negativo tienen la misma autorización y la misma fecha, es una anulación; si no, es una devolución.', 'Lo que ya te explicó deja de aparecer también en "sin explicar".'],
    ['Cuotas de distinto valor', 'Cuando el banco reduce las cuotas de un plan, conserva la cuota de siempre y junta lo que falta en la siguiente. La app ya puede guardar planes así.'],
  ],
  '6.3.0': [
    ['Saldo a favor en cuotas', 'El dinero a favor de una persona ya se puede aplicar a una compra a cuotas. Eliges a qué cuota va, y la lista muestra cuánto falta en cada una.', 'El máximo que ofrece es lo que falta en esa cuota. Si deshaces el movimiento, el dinero vuelve a quedar disponible.'],
  ],
  '6.2.0': [
    ['Compras el día del corte', 'Si compras a cuotas el mismo día del corte, la primera cuota sale en ese extracto y no un mes después. Aplica a los planes nuevos.'],
    ['Abonos parciales de terceros', 'Si alguien te devuelve una parte de una cuota, ese dinero se descuenta de lo que te debe y se suma en "Recibido". Antes el total seguía mostrando la cuota completa.'],
  ],
  '6.1.3': [
    ['Bolsillo en el mes correcto', 'Lo que apartas para una cuota cuenta en el mes de esa cuota y no en el de la compra.', 'Cuando pagas un mes, su bolsillo queda en cero. Lo que te reembolsaron los terceros sigue intacto en Terceros.'],
  ],
  '6.1.1': [
    ['Avisos al guardar', 'Si algo falla mientras registras, editas, pagas o reprogramas, aparece un mensaje de error. Antes el botón no hacía nada.'],
    ['Saldo en bolsillo', 'La cifra grande es el total que apartaste en el mes. Si hay abonos, debajo ves cuánto abonaste y cuánto queda. Antes podía mostrar $0 aunque hubiera dinero apartado.'],
  ],
  '6.1.0': [
    ['Reprogramar más fácil', 'El botón para reprogramar el saldo está en la fila de cada compra a cuotas, en Diferidas.', 'Las dos formas de cambiar cuotas tienen nombres distintos: una rehace el plan desde el inicio y la otra reparte solo lo que queda.', 'Si el banco ya cobró cuotas, el formulario de la compra no deja cambiar el número y te lleva a la opción que conserva el historial.'],
    ['Cuotas ya cobradas', 'Las cuotas cobradas de un plan reprogramado muestran lo que falta por pagar. Antes salían en cero aunque siguieran pendientes.', 'Mientras su mes siga abierto, también aparecen en Compras para que puedas apartarles dinero.'],
    ['Reglas de RappiCard', 'RappiCard solo deja cambiar las cuotas de las compras del extracto abierto. Las demás salen bloqueadas y la app explica el motivo.'],
  ],
  '6.0.0': [
    ['Ordena tus compras', 'Cada compra tiene dos flechas para subirla o bajarla dentro de su día, y ese orden se conserva aunque la edites. Una compra dividida se mueve con todas sus partes.', 'Para llevarla a otro día, cámbiale la fecha.'],
    ['Devoluciones en su mes', 'Cuando el banco devuelve una compra, el dinero rebaja el extracto anterior que tengas sin pagar, como lo hace el banco. Una línea explica de qué compra viene.', 'La compra sigue marcada como "Reversada" en su mes. La deuda total y el cupo no cambian.', 'Las devoluciones que ya habías registrado se acomodan solas al abrir esta versión.'],
  ],
  '5.9.8': [
    ['Bolsillo de internacionales', 'La tabla de Compras pedía unos pesos más de los que la app dejaba guardar y la compra se quedaba en "bolsillo parcial". Ahora usa la tasa del día de la compra, igual que el resto de la app.', 'Era solo la cifra en pantalla: tu dinero, los bolsillos y el pago mínimo siempre se calcularon bien.'],
  ],
  '5.9.7': [
    ['Pago mínimo de RappiCard', 'Al conciliar, la app reconoce el pago mínimo impreso en el extracto y lo ofrece con un clic. No lo confunde con el "Pago alternativo", que es mucho menor.'],
    ['Devoluciones de RappiCard', 'El asistente identifica cuando un comercio te devuelve el dinero y ofrece anular la compra, como en las demás tarjetas.'],
  ],
  '5.9.6': [
    ['Pagos de RappiCard', 'El asistente encuentra el pago con que saldaste el mes anterior y ofrece registrarlo con un clic. Antes no lo veía, porque ese banco escribe la fecha de otra forma.', 'El total de pagos que imprime el extracto ya no se cuenta como un pago aparte.'],
  ],
  '5.9.5': [
    ['Lectura de tasas', 'Cuando el banco publica sus tasas en un PDF, la app lo lee completo y en orden. Las tasas que obtiene de Bancolombia y RappiCard son las mismas de antes.'],
  ],
  '5.9.4': [
    ['Tasa correcta para cada compra', 'Al registrar una compra manda la tasa que la app leyó de la web ese mes. Antes copiaba la de otras compras y, si una estaba mal, las siguientes heredaban el error.', 'Los meses anteriores no cambian.'],
  ],
  '5.9.3': [
    ['Tasas de Bancolombia', 'La app vuelve a leer la tasa de Bancolombia, que desde finales de julio no encontraba. Conviene consultar de nuevo la de tus tarjetas.', 'Si el banco bloquea la consulta, la app lo explica y ofrece abrir la página en tu navegador para copiar la cifra a mano.'],
  ],
  '5.9.2': [
    ['Reglas corregidas', 'Se corrigieron varios ejemplos en las reglas de cada banco que el asistente lee antes de analizar un extracto. Un ejemplo mal hecho podía llevarlo a conclusiones equivocadas.'],
  ],
  '5.9.1': [
    ['Compras divididas y conciliación', 'El asistente ya puede mover de mes una compra dividida, con todas sus partes, sus fechas y el dinero apartado.'],
    ['Primero las compras', 'La cifra del extracto solo se puede fijar cuando resuelves los cambios de compras pendientes. Así ninguna queda pagada en el mes equivocado.', 'Si el asistente se equivoca en un hallazgo, puedes descartarlo y también deshacer el descarte.'],
    ['Confirmaciones al día', 'Las ventanas de confirmación muestran las cifras actuales y no las del momento del análisis. Si no hay nada que mover, la app lo dice.'],
  ],
  '5.9.0': [
    ['Pago mínimo del extracto', 'Al conciliar el PDF, la app reconoce el pago mínimo que imprime el banco y ofrece usarlo con un clic. Su propio estimado se guarda aparte, para comparar.'],
    ['Mover una compra dividida', 'El campo "Ciclo (avanzado)" también funciona en compras divididas: se mueven completas, sin perder el reparto ni el dinero apartado.'],
    ['Asistente más confiable', 'El modelo de IA se elige de una lista en vez de escribir su nombre, y se quitaron seis que ya no existían.', 'Se corrigieron varios problemas que dejaban el análisis a medias. Si algo falla, el asistente lo dice con detalle.'],
    ['Orden interno', 'La app se reorganizó por dentro para que los próximos cambios sean más rápidos y seguros. Ninguna cifra se movió.'],
  ],
  '5.8.1': [
    ['Respuestas a tiempo', 'Si la app no encuentra algo, lo dice de inmediato. Antes la pantalla podía quedarse cargando sin ningún aviso.'],
  ],
  '5.8.0': [
    ['Un mes se cierra al pagarlo', 'Puedes registrar, editar, borrar o poner a cuotas las compras de un mes que ya cortó mientras no lo hayas pagado. Los meses pagados siguen bloqueados.'],
    ['Tasas de la fecha de compra', 'Al registrar una compra de días atrás, la app usa la tasa de interés y el valor del dólar de ese día y no los de hoy.'],
    ['Aviso del pago mínimo', 'Si registras algo en un mes cuyo pago mínimo tomaste del extracto, la app avisa que esa cifra no lo incluye y tú decides si la conservas.'],
  ],
  '5.7.2': [
    ['Margen al pagar', 'El aviso muestra el margen real de cada mes. Si ya cargaste la cifra del extracto, no hay margen: ese valor va tal cual.', 'El margen aplica a todas las tarjetas mientras el pago mínimo sea un estimado de la app.'],
  ],
  '5.7.1': [
    ['Pagar sin conciliar', 'Puedes escribir el valor exacto que pide el banco y la app lo acepta como pago completo si la diferencia con su estimado es menor a $2.000. El mes se ajusta solo a lo que pagaste.', 'Un abono parcial sigue siendo un abono y no cierra el mes. Si ya conciliaste el extracto, se exige la cifra exacta.'],
  ],
  '5.7.0': [
    ['Pago mínimo de RappiCard', 'Al conciliar, la app lee el pago mínimo impreso en el extracto y lo propone al pagar. En la lista aparece marcado como "Del extracto".', 'Hacía falta porque el banco cobra intereses por cada día que pasa hasta que pagas, y eso no se puede saber por adelantado.'],
    ['Nombres como en el extracto', 'Los nombres de tus compras de RappiCard quedaron iguales a los del extracto. Si el tuyo decía más, pasó a la nota personal.', 'La app también reconoce los comercios que el banco parte en dos líneas.'],
  ],
  '5.6.3': [
    ['Análisis que cuadra', 'El asistente verifica que las diferencias que encontró sumen el descuadre del pago mínimo, y muestra cuánto explica cada una.', 'Usa la fórmula exacta de cada banco, sin porcentajes que no estén impresos en tu extracto.'],
    ['Compras que sobran', 'Si registraste una compra dos veces, el asistente ofrece borrar la que el banco no cobró, aunque el mes ya haya cortado. Siempre pide confirmación.'],
    ['Conciliar RappiCard', 'La app empareja cada compra y cada cuota con su línea del extracto y dice cuál sobra o cuál falta.'],
  ],
  '5.6.2': [
    ['Compras que se unían solas', 'Dos compras del mismo comercio, el mismo día y con un responsable podían aparecer unidas como una compra dividida. Ya no pasa.', 'Si tienes una unida por error, elimínala y registra cada compra por separado mientras su mes siga abierto. Usa "Eliminar", no "Editar".'],
  ],
  '5.6.1': [
    ['Dinero a favor', 'Cada movimiento muestra de qué mes es la compra. Los de meses ya pagados se ven como "Mes pagado", y los de meses abiertos se pueden deshacer.', 'El botón se oculta cuando no queda saldo y todo ese dinero se usó en meses ya pagados.'],
    ['Correcciones', 'Al apartar o quitar dinero en un mes pagado, la compra conserva su estado "Pagado".', 'Se arregló un caso en que el dinero de una persona se contaba dos veces después de una devolución del banco.'],
  ],
  '5.6.0': [
    ['Reprogramar lo de un tercero', 'Ya puedes cambiar las cuotas de una compra de otra persona aunque te haya reembolsado una parte o todo. Lo que ya te pagó no se le vuelve a cobrar.', 'Si te había adelantado cuotas que desaparecen con el plan nuevo, ese dinero queda a su favor para que decidas dónde aplicarlo.'],
    ['Todo en Diferidas', 'Las deudas que vienen de una reprogramación se manejan solo desde Diferidas. En los meses pasados, sus cuotas se ven como "Pagado" y con su número.'],
    ['Centavos', 'Una cuota reembolsada al peso exacto ya no aparece como pendiente en Terceros.'],
  ],
  '5.5.3': [
    ['Cuotas ya facturadas', 'Las cuotas facturadas de una compra reprogramada se ven solo en Diferidas, igual que cualquier otra cuota pagada.'],
  ],
  '5.5.2': [
    ['Reprogramadas sin duplicados', 'El saldo reprogramado aparece solo en Diferidas y ya no se repite en Compras. En los meses pasados también se ven sus cuotas facturadas.'],
  ],
  '5.5.1': [
    ['La última cuota del plan', 'Si al reprogramar queda una sola cuota, se muestra en Diferidas como la última del plan, por ejemplo "Cuota 2/2", con su tabla de amortización.'],
  ],
  '5.5.0': [
    ['Reprogramar lo de un tercero', 'Puedes cambiar las cuotas de una compra de otra persona si todavía no te ha reembolsado nada. La deuda sigue a su nombre.', 'Si ya te reembolsó algo, el botón queda bloqueado para no descuadrar su cuenta.'],
  ],
  '5.4.0': [
    ['Compras ordenadas al instante', 'Al registrar o editar una compra, su fila pasa de inmediato al primer lugar de su día. Los pagos y las correcciones del asistente no reordenan la tabla.'],
  ],
  '5.3.0': [
    ['Pagos que faltan', 'El asistente detecta el pago del mes anterior que aparece en el extracto y no está en la app, y ofrece registrarlo con un clic.', 'Solo propone los que cuadran con el pago mínimo o el pago total. Los demás abonos quedan como información.'],
  ],
  '5.2.0': [
    ['Compras a cuotas que faltan', 'Si el extracto trae una cuota como "2 de 36" de una compra que no tienes, el asistente la propone completa: valor total, número de cuotas y mes en que empezó.', 'Si la compra ya existe, no la vuelve a proponer.'],
    ['Modo Demo sin riesgo', 'Las acciones de ejemplo del modo Demo ya no se aplican a tus datos.'],
  ],
  '5.1.0': [
    ['Reprogramar una compra', 'Si el banco cambia las cuotas de una compra después de cobrarte alguna, la app lo refleja: lo cobrado queda igual y el saldo se reparte en las cuotas nuevas. Hay una vista previa antes de aplicar.', 'El dinero apartado pasa a las cuotas nuevas y, si sobra, se libera.'],
  ],
  '5.0.0': [
    ['Compras del siguiente corte', 'La casilla "El banco facturó esta compra en el siguiente corte" funciona también con compras a cuotas y divididas.', 'Al editar una compra dividida con esa casilla, los cambios ya se guardan.'],
  ],
  '4.9.0': [
    ['Compras del siguiente corte', 'Una casilla nueva indica que el banco cobró la compra en el extracto del mes siguiente. Cuenta en el corte correcto y conserva su fecha real.'],
    ['Sugerencias por tarjeta', 'Al escribir el nombre de una compra solo se sugieren comercios que ya usaste en esa tarjeta.'],
  ],
  '4.8.3': [
    ['Mejora interna', 'Se quitó una advertencia técnica que salía al arrancar. No cambia nada en el uso de la app.'],
  ],
  '4.8.2': [
    ['Interés internacional', 'En Terceros, el interés de las compras internacionales cuenta en lo que falta por cubrir. Antes la compra parecía saldada aunque faltara ese interés.', 'Si el dinero a favor de una persona cubre solo el valor, la compra queda con pago parcial y puedes completar el resto.'],
    ['Etiqueta de devolución', 'Una compra de un tercero que el banco devolvió se marca como "reverso" y no como "abono parcial".'],
  ],
  '4.8.1': [
    ['Completar un pago parcial', 'Si el dinero a favor de una persona cubrió solo una parte de una compra, ya puedes registrar el resto que te pagó en efectivo.'],
  ],
  '4.8.0': [
    ['Devoluciones del banco', 'Puedes marcar una compra como devuelta: deja de contar como deuda y libera cupo, pero conserva su registro. El asistente también las detecta en el extracto.', 'Si un tercero ya te la había pagado, el dinero queda a su favor. Puedes aplicarlo a otra deuda suya, marcarlo como devuelto en efectivo o deshacer el movimiento.'],
    ['Meses cerrados', 'Puedes corregir una compra de un mes cerrado, con una confirmación. Los meses pagados siguen bloqueados.'],
    ['Otros ajustes', 'Los intereses de los avances coinciden con los del extracto.', 'En Terceros, la columna "Dinero" dice "Pendiente" o "Pagado" en todas las compras.', 'El asistente ya no intenta modificar una compra dividida: avisa que la edites a mano.'],
  ],
  '4.7.4': [
    ['Abonos parciales', 'La tabla muestra el valor original, cuánto llevas abonado y, en la columna Total, lo que aún debes.', 'Un abono parcial ya no borra el dinero apartado ni deja la compra en "Pendiente" por error.'],
  ],
  '4.7.3': [
    ['Elige el modelo de IA', 'Toda la familia Claude está disponible en la configuración y en cada análisis.'],
    ['Cuotas bien entendidas', 'El asistente sabe que el banco imprime solo el capital de cada cuota y cobra los intereses aparte, así que ya no marca las cuotas como un error.'],
  ],
  '4.7.1': [
    ['De contado a cuotas', 'Si el extracto trae a cuotas una compra que registraste de contado, el asistente la convierte con un clic, aunque el mes haya cerrado. Los meses pagados no se tocan.'],
    ['Copias antiguas', 'La app ya abre copias de seguridad de versiones viejas y las actualiza sola.'],
  ],
  '4.7.0': [
    ['Corte adelantado', 'Los meses que el banco cierra antes de tiempo quedan protegidos desde la fecha real del corte. Las compras posteriores siguen siendo editables.', 'El resumen, los pagos y el asistente muestran el mes en curso real.'],
  ],
  '4.6.0': [
    ['Registrar un corte adelantado', 'Si el banco adelanta el corte, puedes dejarlo registrado y las compras posteriores entran solas al mes siguiente. El asistente lo detecta y ofrece aplicarlo.'],
    ['Conciliación más clara', 'Ya no se repiten sugerencias para el mismo caso, se respeta la fecha de pago que fijaste a mano y los títulos se leen mejor.'],
  ],
  '4.5.6': [
    ['Conciliar el mes en curso', 'Puedes analizar el extracto del mes actual cuando el banco lo envía antes de tiempo.'],
  ],
  '4.5.5': [
    ['Deuda y cupo corregidos', 'Las compras internacionales a cuotas en pesos no sumaban su saldo completo y el cupo mostraba disponible de más. Ya cuentan bien.', 'Si la deuda supera el cupo, la app lo muestra como "Sobrecupo" y en rojo.'],
    ['Nombres sugeridos', 'Al escribir el nombre de una compra, la app sugiere los que ya usaste.'],
  ],
  '4.5.4': [
    ['Compras internacionales', 'Puedes cambiar las cuotas de una compra internacional en pesos mientras el mes esté abierto.', 'Si escribes el valor en pesos y en dólares, la app calcula la tasa de cambio.'],
  ],
  '4.5.3': [
    ['Tablas más compactas', 'El nombre, la nota personal y el número de cuota van en una sola línea. Diferidas también muestra la nota de cada compra.'],
  ],
  '4.5.2': [
    ['Orden de las compras', 'Entre compras de la misma fecha, la más reciente queda arriba, también si es dividida.'],
  ],
  '4.5.1': [
    ['Meses cerrados protegidos', 'En un mes cerrado no se pueden crear, borrar ni mover compras. Al editar una solo cambian el nombre y las notas; el resto se ve en gris.'],
    ['Dividir una compra', 'Tu parte es una fila más de la lista: escribes cuánto asumes, la borras si no pagas nada o repartes en partes iguales.', 'Las partes deben sumar el valor exacto de la compra. Si falta o sobra, la app lo muestra y no deja guardar.'],
    ['Estado real de las cuotas', 'Las compras a cuotas muestran si están pendientes, en bolsillo o pagadas, en vez de "Diferida".'],
  ],
  '4.5.0': [
    ['Cambiar las cuotas', 'Mientras el mes esté en curso puedes pasar una compra de contado a cuotas, cambiar el número o volver a una sola. Conserva su fecha y el dinero apartado.', 'Cuando el mes cierra, las cuotas ya no se cambian a mano, pero sí el nombre y la nota.'],
  ],
  '4.4.2': [
    ['Cuotas en Terceros', 'Cada cuota muestra si ya la pagaste al banco, aparte de lo que el tercero todavía te debe.'],
  ],
  '4.4.1': [
    ['Cuotas de un tercero', 'En Diferidas, la cuota de otra persona se ve en gris y su dinero se maneja solo desde Terceros. Tu parte de una compra dividida funciona como siempre.'],
  ],
  '4.4.0': [
    ['Dos tasas en un extracto', 'Si tu extracto abarca dos meses puede traer dos tasas de interés. El asistente lee la de cada compra internacional y las actualiza con un clic.'],
  ],
  '4.3.2': [
    ['Cortes adelantados o atrasados', 'El asistente entiende los dos casos y ofrece mover cada compra al mes en que el banco la cobra.', 'Las cuotas y los avances se comparan por su capital, que es lo que imprime el banco.'],
    ['Nombres y grupos', 'Puedes corregir el nombre y la nota de una compra a cuotas o de un avance, y el cambio se ve en toda la app.', 'Diferidas agrupa las compras divididas en una fila principal con sus partes debajo.'],
  ],
  '4.3.1': [
    ['Fechas del banco', 'El asistente detecta si el banco movió la fecha límite de pago y la ajusta con un clic. No altera intereses ni pago mínimo.', 'También avisa si la fecha de corte no coincide y ofrece mover las compras que quedaron por fuera.'],
  ],
  '4.3.0': [
    ['Más tarjetas en el asistente', 'La conciliación entiende los extractos de Bancolombia Mastercard y American Express, RappiCard y Nu.', 'Las compras en dólares se comparan en dólares, sin pasar por la tasa de cambio.'],
  ],
  '4.2.1': [
    ['Compras emparejadas', 'La app empareja sola las compras que coinciden en monto, fecha y comercio antes de consultar a la IA. Ya no confunde dos compras del mismo valor.'],
  ],
  '4.2.0': [
    ['El mismo interés en todas partes', 'El interés de las compras internacionales es igual en el inicio, en Pagos y en el detalle de cada compra.'],
    ['Tasa del extracto', 'El asistente lee la tasa de tus compras internacionales y, si no coincide con la guardada, muestra el cambio y lo aplica con tu confirmación.'],
  ],
  '4.1.1': [
    ['Cuotas de un tercero', 'Una cuota se descuenta de lo que te deben solo cuando la persona te la devuelve. Antes se descontaba al pasar la fecha de corte.'],
  ],
  '4.1.0': [
    ['Cuotas reprogramadas', 'Si el banco cambia las cuotas de una compra, el asistente lo detecta y ofrece ajustarlas, parejas o con montos distintos.'],
    ['Tu contexto en el análisis', 'Puedes escribirle una aclaración a la IA y volver a analizar sin subir el PDF de nuevo. También eliges el modelo de cada proveedor.'],
    ['Bolsillo más ordenado', 'Al pagar un mes o abonar a capital se libera lo que apartaste para tus propias compras. Lo de los terceros queda intacto y solo se maneja desde Terceros.'],
    ['Nombre y nota', 'Cada compra tiene el nombre con que llega al banco y una nota personal opcional.'],
    ['Tasa fija por compra', 'Las compras internacionales conservan la tasa con que se registraron, así que su interés no cambia si después cambia la tasa de la tarjeta. Una columna nueva la muestra.'],
  ],
  '4.0.0': [
    ['Asistente de IA', 'Subes el PDF del extracto y la app lo compara con tus movimientos para explicar por qué no coincide el pago mínimo. Las correcciones se aplican con un clic y tu confirmación.', 'Funciona con OpenAI, Claude, Gemini o DeepSeek usando tu clave, que se guarda cifrada en tu equipo. Hay un modo Demo sin conexión.'],
    ['Privacidad', 'Antes de enviar algo, la app oculta tus datos personales y te muestra una vista previa. También puedes copiar el texto y usarlo en la IA que prefieras.', 'Si el PDF tiene contraseña, la app la pide y no la guarda.'],
    ['Abono a capital', 'Si una compra abonada tenía dinero apartado, ese dinero se libera y la app dice cuánto.'],
  ],
  '3.5.0': [
    ['Elegir el mes de una compra', 'Con "Ciclo (avanzado)" fijas a qué mes pertenece una compra sin cambiar su fecha. Sirve cuando el banco pasa una cuota a otro mes.'],
  ],
  '3.4.1': [
    ['Abono a capital en vivo', 'Mientras escribes el monto ves a qué deudas se aplica, cuánto a cada una y cuáles quedan saldadas.'],
  ],
  '3.4.0': [
    ['Próximos pagos al día', 'El inicio siempre muestra el pago mínimo actualizado, sin tener que entrar a la tarjeta.'],
    ['Pantalla de carga', 'Los mensajes son más limpios y el porcentaje de descarga va junto a la barra.'],
  ],
  '3.3.3': [
    ['Compras de fin de mes', 'Las compras de días como el 31 podían quedar un mes adelante. Ya caen en el mes correcto, y las que estaban mal se acomodan solas.'],
    ['El mes que corresponde', 'Al abrir una tarjeta ves el mes en curso según su corte, o el anterior si todavía no lo has pagado.', 'Ya no se pueden agregar compras a un mes pagado.'],
    ['Cifras parejas', 'Las tarjetas del inicio usan la misma letra, y "COP" solo aparece donde también hay dólares.'],
  ],
  '3.3.2': [
    ['Bolsillo', 'Ya no permite apartar más de lo que cuesta la compra y se ajusta si después le bajas el valor.', 'El interés internacional que ya apartaste deja de aparecer como deuda del tercero.'],
    ['Cupo y próximos pagos', 'El día del corte la app ya no muestra un falso sobrecupo.', 'Próximos pagos solo muestra lo pendiente de cada tarjeta después de su corte.'],
  ],
  '3.3.1': [
    ['Cupo disponible', 'La tarjeta de cupo muestra cuánto te queda disponible, o "Sobrecupo" si la deuda lo supera.'],
  ],
  '3.3.0': [
    ['De dividida a personal', 'Puedes volver tuya una compra dividida: se juntan las partes y se conserva el dinero apartado. Si alguien ya te había pagado, la app pide una confirmación extra.'],
    ['Ediciones más seguras', 'Editar una compra ya no borra su estado de bolsillo.', 'Al dividir, la app no deja filas sin persona ni personas repetidas.', 'El número de cuotas se define al crear la compra.'],
  ],
  '3.2.3': [
    ['Si falla la actualización', 'Puedes cerrar la app o continuar con la versión actual. Durante la descarga se ve el porcentaje.'],
  ],
  '3.2.2': [
    ['Si falla la actualización', 'La app lo dice y pide cerrarla para intentarlo de nuevo, en vez de abrir la versión vieja sin avisar.'],
  ],
  '3.2.1': [
    ['Pantalla de carga', 'Se ve bien durante toda la búsqueda de actualizaciones, y el aviso de falta de conexión aparece cuando corresponde.'],
  ],
  '3.2.0': [
    ['Actualización al iniciar', 'Antes de abrir tus datos, la app busca actualizaciones y las instala. La pantalla de carga muestra el progreso.', 'Sin internet, puedes continuar con la versión actual o cerrar.'],
  ],
  '3.1.2': [
    ['Detalle de tu deuda', 'La tarjeta "Deuda Personal" muestra cuánto viene de compras, avances, diferidas e intereses.', 'La ventana de novedades conserva un tamaño compacto y solo se desplaza la lista.'],
  ],
  '3.1.1': [
    ['Bolsillo en dólares', 'Puedes apartar dinero en dólares para las compras de tus Mastercard y American Express de Bancolombia.'],
    ['Dólar del día', 'La app consulta cada día la tasa oficial (TRM) para estimar el cupo usado y para completar la tasa al registrar una compra en dólares.'],
    ['Pesos y dólares separados', 'Las tarjetas del inicio muestran los pesos arriba y los dólares abajo, y las tablas tienen una columna para cada moneda.', 'Las tarjetas con las dos monedas siempre muestran sus dos pagos mínimos.'],
    ['Terceros', 'Una deuda se oculta solo cuando el mes está pagado al banco y la persona ya te pagó.'],
  ],
  '3.1.0': [
    ['Cuentas en pesos y dólares', 'En las Mastercard y American Express de Bancolombia puedes pagar por separado la parte en pesos y la parte en dólares. El mes se cierra cuando las dos están al día.', 'Tarjetas, tablas, pagos, bolsillo y Terceros muestran cada moneda por su lado.'],
    ['Historial de tarjetas cerradas', 'Se cargó el historial completo de tres tarjetas antiguas, sin cuotas pendientes hacia el futuro.'],
  ],
  '3.0.0': [
    ['Orden de las tarjetas', 'Elige en qué orden aparecen tus tarjetas en la barra lateral y en el inicio.'],
    ['Tarjetas inactivas', 'Puedes archivar una tarjeta desde su edición. Queda en "Historial / Inactivas", con todo su contenido, y deja de contar en los totales.'],
  ],
  '2.9.0': [
    ['Compras internacionales', 'En la Visa de Bancolombia, la app te recuerda marcar una compra como internacional si ya lo hiciste antes con ese comercio. Es solo un aviso y aprende de lo que marcas.'],
  ],
  '2.8.3': [
    ['Tablas alineadas', 'Compras y Diferidas tienen las mismas columnas alineadas. En Diferidas y Avances, bolsillo y estado van en una sola.'],
  ],
  '2.8.2': [
    ['Responsable de cada compra', 'Las tablas tienen una columna con el nombre y el color de la persona.'],
    ['Resumen reordenado', 'Las diferidas van después de las compras y los avances al final. Las compras divididas se marcan en azul.'],
  ],
  '2.8.1': [
    ['Fechas y cuotas', 'Al corregir la fecha o la tarjeta de una compra a cuotas, sus cuotas pasan a los meses correctos. Las que estaban mal se arreglan solas.'],
  ],
  '2.8.0': [
    ['Meses pagados protegidos', 'Cuando pagas un extracto, sus compras, diferidas y avances ya no se pueden editar ni borrar. Los avances solo se pueden cambiar durante su primer mes.'],
    ['Estados más claros', '"Pagado" aparece solo en la columna Estado, y las compras divididas calculan bien su bolsillo parcial.'],
  ],
  '2.7.16': [
    ['Dividir solo entre terceros', 'Puedes repartir toda la compra entre otras personas y dejar tu parte en $0. Hay un botón para incluirte y otro para no hacerlo.'],
  ],
  '2.7.15': [
    ['Sobre el cupo disponible', 'Una nota explica por qué el disponible puede ser distinto al del banco: intereses que aún no se facturan y cuota de manejo del mes.'],
  ],
  '2.7.14': [
    ['Cupo total corregido', 'El cupo total del inicio coincide con la suma de tus tarjetas. Antes no contaba algunos abonos ni cuotas vencidas.'],
  ],
  '2.7.13': [
    ['Fecha límite a mano', 'Puedes escribir la fecha límite real de cada mes cuando el banco la mueve. Aparece marcada como manual y no cambia los cálculos.'],
  ],
  '2.7.12': [
    ['Detalle del bolsillo', 'La tarjeta muestra cuánto apartaste, cuánto ya abonaste al extracto y cuánto queda.'],
  ],
  '2.7.11': [
    ['Bolsillo de avances', 'La tarjeta "Saldo en Bolsillo" solo suma lo apartado para el mes que ves.'],
  ],
  '2.7.10': [
    ['Me deben en meses pasados', 'La cifra del corte ya incluye las cuotas pendientes de terceros en cualquier mes.'],
  ],
  '2.7.9': [
    ['Bolsillo por mes en avances', 'Cada cuota de un avance guarda su propio dinero apartado, y la ventana dice qué cuota estás viendo.'],
  ],
  '2.7.7': [
    ['Cuotas de meses futuros', 'Al avanzar en el Resumen, avances y diferidas muestran la cuota correcta de cada mes.'],
  ],
  '2.7.6': [
    ['Ventana de novedades', 'Trae lo mismo que la 2.7.5 y corrige esta ventana, que mostraba código en lugar de los iconos.'],
  ],
  '2.7.5': [
    ['Tarjetas Nu', 'La primera cuota de una compra diferida no cobra intereses, como lo hace Nu. Se agregaron 25 meses de historial.'],
    ['Tasas', 'Las direcciones de consulta de tasas se actualizan para todas las tarjetas desde Configuración. Se cambió un enlace roto por el documento oficial de Nu.'],
  ],
  '2.7.4': [
    ['Consulta de tasas', 'Si borras la dirección de un banco predefinido, la app recupera la oficial. También hay un botón para restaurarla.'],
    ['Copias de seguridad', 'Al restaurar una copia de una versión anterior, la app la actualiza sola. Antes pide confirmación y al final pide reiniciar.'],
  ],
  '2.7.3': [
    ['Detalles visuales', 'Se quitó un emoji que quedaba en el desglose en dólares del extracto.'],
  ],
  '2.7.2': [
    ['Mastercard de Bancolombia', 'Las compras en dólares a una cuota ya no suman intereses si se pagan a tiempo.', 'El desglose del extracto sigue el orden del banco: primero pesos y después dólares. La deuda en dólares se ve aparte.'],
  ],
  '2.7.1': [
    ['Compras divididas', 'Al dividir una compra existente ya no se duplica. Marcarla como internacional se aplica a todas sus partes.'],
  ],
  '2.7.0': [
    ['Intereses internacionales', 'Solo se cobran en la Visa de Bancolombia, según un extracto real. Se ven en Pagos, en el desglose del extracto y en cada parte de una compra dividida.', 'El interés de la compra de un tercero cuenta en lo que te debe y no en tu deuda personal.'],
    ['Formulario más simple', 'Una sola casilla indica que la compra es internacional. Las columnas de interés se ocultan en las tarjetas que no lo cobran.', 'Se corrigió un 0 que se pegaba al nombre de las compras nuevas.'],
  ],
  '2.6.7': [
    ['Orden del inicio', '"Intereses del Mes" y "Me Deben" cambiaron de lugar.'],
  ],
  '2.6.6': [
    ['Intereses internacionales', 'El inicio los incluye en lo que te deben y en los intereses del mes, con su detalle.', '"Apartar todo" sugiere el valor de la compra más su interés.'],
  ],
  '2.6.5': [
    ['Pago mínimo de Bancolombia', 'El cálculo se acerca mucho más al del banco, también en los intereses de los avances.', 'Puedes marcar una compra como internacional aunque se cobre en pesos.'],
    ['Diferidas', 'Un plan solo se da por terminado cuando todos sus meses están pagados.'],
  ],
  '2.6.4': [
    ['Bolsillo por cuota', 'Incluye los mismos cambios de la 2.6.2.'],
  ],
  '2.6.3': [
    ['Novedades al día', 'Se agregaron a esta ventana los cambios de la 2.6.1 y la 2.6.2.'],
  ],
  '2.6.2': [
    ['Bolsillo por cuota', 'Cada cuota de una compra diferida guarda su propio dinero apartado, tanto en tus compras como en Terceros.', 'Se corrigió el número de cuota que mostraba la ventana del bolsillo.'],
  ],
  '2.6.1': [
    ['Correcciones', 'Lo que te deben en el corte usa solo la parte del tercero en las compras divididas a cuotas.', 'El número de cuota es el correcto al ver meses pasados.'],
  ],
  '2.6.0': [
    ['Resumen reorganizado', '"Deuda Personal" suma lo tuyo del mes, y "Me Deben Corte" lo que te debe cada persona en ese mes. El total que te deben queda arriba.'],
  ],
  '2.5.2': [
    ['Compras divididas', 'Puedes apartar dinero para la parte de un tercero desde el Resumen o desde Terceros, con el mismo resultado.', 'En Pagos, las diferidas divididas se ven agrupadas por persona.'],
  ],
  '2.5.1': [
    ['Compras divididas', 'En Pagos se ven como una sola compra con sus partes, y también puedes apartar dinero para la tuya.'],
  ],
  '2.5.0': [
    ['Primera cuota en Bancolombia', 'Algunas tarjetas cobran el interés de la primera cuota y otras lo pasan a la segunda. La app te pregunta cómo lo hace cada una de las tuyas.'],
  ],
  '2.4.4': [
    ['Bolsillo más simple', 'Lo que escribes siempre se suma a lo que ya tenías apartado.'],
  ],
  '2.4.3': [
    ['Bolsillo en Terceros', 'El botón abre la misma ventana que en el Resumen, para apartar todo o una parte. Los totales se actualizan al momento.'],
  ],
  '2.4.2': [
    ['Un solo botón', 'En las cuotas de terceros, "Bolsillo" reemplaza a "Pagado" y "Abonar". El cambio se ve igual en Terceros y en el Resumen, y se puede quitar con un clic.'],
  ],
  '2.4.1': [
    ['Cuotas de terceros', 'Marcar una cuota como pagada ya no marca también las siguientes.'],
  ],
  '2.4.0': [
    ['Avances', 'Solo se pueden editar en el mes en que los recibiste.'],
    ['Compras divididas', 'Incluye lo de la 2.3.9: se editan y se borran completas desde la fila principal.'],
  ],
  '2.3.9': [
    ['Compras divididas', 'Desde la fila principal puedes agregar o quitar personas, cambiar montos y fecha, o borrar la compra completa.', 'Al borrar una compra, el cupo disponible vuelve a su valor.'],
  ],
  '2.3.8': [
    ['Bolsillo en diferidas', 'Ya puedes apartar la cuota de las diferidas que no tienen una compra asociada, como las de RappiCard, y ese dinero suma en el bolsillo del inicio.'],
  ],
  '2.3.7': [
    ['RappiCard', 'La fecha de pago es 14 días después del corte. Las compras a una cuota en pesos ya no suman intereses.', 'El pago total incluye los intereses del mes y queda muy cerca del extracto.'],
  ],
  '2.3.6': [
    ['Calculadora', 'Simula las cuotas de un avance o de una compra. Al elegir la tarjeta se llenan la tasa y el día de corte.'],
  ],
  '2.3.5': [
    ['Más detalle en el inicio', 'La deuda total se divide en avances, diferidas y compras, y los intereses del mes en diferidas y avances.'],
  ],
  '2.3.4': [
    ['Terceros', 'Cada mes muestra lo pendiente y lo recibido junto a su nombre, y cada persona su total.'],
  ],
  '2.3.3': [
    ['Diferidas', 'Puedes apartar la cuota del mes desde la tabla, que la muestra en rojo si está pendiente y en verde si está pagada.', 'El dinero apartado se guarda al peso, sin diferencias de centavos.'],
  ],
  '2.3.2': [
    ['Bolsillo para avances', 'Puedes apartar la cuota del mes de un avance, y se suma al saldo en bolsillo.', 'Los avances y las diferidas de un mes pagado se marcan como pagados.'],
  ],
  '2.3.1': [
    ['Orden interno', 'La app se reorganizó por dentro. No cambia nada en su uso.'],
  ],
  '2.3.0': [
    ['Inicio', 'Muestra el cupo total con su barra, la deuda y el disponible, y cuánto te debe cada persona.'],
    ['Bolsillo', 'Funciona con compras a cuotas y con cada parte de una compra dividida.'],
    ['Pagos', 'Las compras se marcan como pagadas solo cuando cubres el pago mínimo.'],
  ],
  '2.2.4': [
    ['Pagos por vencer', 'Un pago se ve en naranja cuando faltan 5 días o menos para la fecha límite.'],
  ],
  '2.2.2': [
    ['Pago mínimo en Visa', 'Ya no se separa en pesos y dólares; eso solo aplica a Mastercard y American Express.'],
  ],
  '2.2.1': [
    ['Correcciones', 'Diferidas muestra la cuota del mes elegido. Se arregló un error que impedía abrir la app.'],
  ],
  '2.2.0': [
    ['Tarjetas Nu', 'La app calcula las tarjetas Nu, con la primera cuota sin intereses, y consulta sus tasas en el documento oficial.'],
  ],
  '2.1.5': [
    ['Cuotas de compras divididas', 'Una compra a cuotas y dividida muestra la cuota del mes, la total y la de cada persona.'],
  ],
  '2.1.4': [
    ['Dividir una compra', 'Reparte una compra entre varias personas, en partes iguales o con montos distintos, también si es a cuotas.'],
    ['Terceros', 'Las cuotas aparecen en el mes en que se pagan y puedes registrar abonos. El total descuenta lo que ya recibiste.'],
  ],
  '2.1.3': [
    ['Más bancos', 'La app calcula Bancolombia y RappiCard con las reglas de cada uno.'],
    ['Pesos y dólares', 'Mastercard y American Express separan sus compras, intereses y pago mínimo en cada moneda.'],
    ['Historial y avisos', 'Los extractos pagados conservan sus movimientos. Próximos pagos distingue lo vencido de lo que está por vencer.', 'El abono a capital muestra cómo se reparte antes de confirmar.'],
  ],
  '1.6.0': [
    ['Abonos', 'Puedes pagar el extracto en varias partes y ver el avance. El abono a capital se aplica primero a las compras y después a los avances.', 'La deuda total se actualiza al registrar cada abono.'],
    ['Comisión de avance', 'Se puede registrar y se suma a la primera cuota.'],
  ],
  '1.5.3': [
    ['Desglose del extracto', 'Todos los movimientos van en orden de fecha, con su tipo, su valor en dólares y subtotales al final.'],
  ],
  '1.5.2': [
    ['Datos por mes', 'Los datos del corte cambian según el mes elegido, y Pagos separa lo que falta, el mes actual, los próximos y el historial.', 'El día ya no cambia a las 7 de la noche.'],
  ],
  '1.5.1': [
    ['Bolsillo', 'Haz clic en el estado de una compra para apartar dinero, todo o una parte. Puedes agregar o retirar cuando quieras.'],
    ['Pago mínimo', 'Se separa en pesos y dólares cuando tienes compras en dólares.'],
  ],
  '1.4.9': [
    ['Próximos pagos', 'El inicio muestra el pago mínimo pendiente de cada tarjeta y lo quita cuando registras el pago.'],
  ],
  '1.4.8': [
    ['Resumen y próximos pagos', 'El resumen muestra lo general arriba y el corte abajo. El inicio cuenta los días para cada pago.'],
    ['Abono a capital', 'Respeta el orden en que registraste los movimientos, y los avances muestran cuánto interés ahorras.'],
    ['Correcciones', 'Se arreglaron la consulta de tasas de Bancolombia y la actualización automática en Mac.'],
  ],
  '1.4.1': [
    ['Bancos listos para usar', 'Al crear una tarjeta eliges el banco y se llena la dirección de sus tasas. Puedes agregar otros en Configuración.', 'Las tasas se pueden escribir anuales o mensuales.'],
    ['Ventanas', 'Tienen botón de cerrar y no se cierran al hacer clic afuera.'],
  ],
  '1.3.1': [
    ['Icono', 'La aplicación estrena icono.'],
  ],
  '1.3.0': [
    ['Historial', 'La app guarda un registro de lo que haces y de la tarjeta en que lo hiciste.'],
    ['Valores más claros', 'Los montos muestran puntos de miles mientras escribes y aceptan decimales.'],
  ],
  '1.2.0': [
    ['Compras en dólares', 'Si escribes el valor en pesos, la app calcula la tasa.'],
    ['Actualizaciones', 'Un aviso muestra el avance de cada actualización.'],
    ['Configuración', 'Incluye información del sistema, y al mover la base de datos la app pide reiniciar.'],
  ],
};
