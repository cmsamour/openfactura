/**
 * Ticket térmico de 58 mm para un DTE, en blanco y negro, pensado para el punto de venta.
 *
 * No sustituye la representación gráfica de página (`generarPdfDte`), que sigue el diseño sugerido
 * del Manual Funcional (XXII). Este formato es una impresión compacta: cada ítem ocupa dos líneas y
 * se omiten las secciones vacías. Aun así los valores salen del JSON, sin recalcular (Normativa 2.0,
 * Anexo I, regla 4), y siempre van el código de generación, el número de control, el sello de
 * recepción y el QR de consulta pública (Manual Técnico, sección 5).
 *
 * pdf-lib y qrcode-generator son JS puro: funciona en Node y Cloudflare Workers.
 */
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib'
import qrcode from 'qrcode-generator'
import { distritosDe, municipiosDe, valorCatalogo } from '../catalogs'
import { urlConsultaPublica } from '../ids'
import { tipoDeDocumento } from '../schemas'
import { NOMBRES_DTE, type Dte } from '../types'

/** Ancho de un rollo de 58 mm, en puntos PDF (72 pt = 1 in). */
export const ANCHO_TICKET_PT = (58 * 72) / 25.4

const PT_POR_MM = 72 / 25.4
const MARGEN_X = 2.2 * PT_POR_MM
const MARGEN_Y = 3 * PT_POR_MM
const CONTENIDO = ANCHO_TICKET_PT - MARGEN_X * 2
/** Por debajo del tope histórico de página (14400 pt) para que visores y impresoras lo abran. */
const TOPE_PAGINA = 980

const NEGRO = rgb(0, 0, 0)
const BLANCO = rgb(1, 1, 1)

export interface OpcionesTicket {
  /** Nombre en el campo «Producer» de los metadatos del PDF (por defecto «Open Factura»). */
  productor?: string
}

/** Helvetica estándar usa WinAnsi: se sustituye lo que no puede codificar. */
const limpiar = (texto: unknown) =>
  String(texto ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF€–—‘’“”•…]/g, '?')

const vacio = (v: unknown) => v === null || v === undefined || v === ''
const dinero = (v: unknown) =>
  `$${Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const numero = (v: unknown) =>
  Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 })

/** Parte una URL después de `?`, `&`, `=` o `-`, para no cortar un segmento del código de generación. */
function partirEnCortes(url: string, fuente: PDFFont, tamano: number, ancho: number): string[] {
  const s = limpiar(url).trim()
  if (!s) return []
  const trozos: string[] = []
  let buf = ''
  for (const ch of s) {
    buf += ch
    if (ch === '?' || ch === '&' || ch === '=' || ch === '-') {
      trozos.push(buf)
      buf = ''
    }
  }
  if (buf) trozos.push(buf)
  const lineas: string[] = []
  let linea = ''
  for (const trozo of trozos) {
    if (fuente.widthOfTextAtSize(trozo, tamano) > ancho) {
      if (linea) lineas.push(linea)
      linea = ''
      lineas.push(...partir(trozo, fuente, tamano, ancho))
      continue
    }
    const candidato = linea + trozo
    if (linea && fuente.widthOfTextAtSize(candidato, tamano) > ancho) {
      lineas.push(linea)
      linea = trozo
    } else linea = candidato
  }
  if (linea) lineas.push(linea)
  return lineas
}

function partir(texto: string, fuente: PDFFont, tamano: number, ancho: number): string[] {
  const limpio = limpiar(texto).trim()
  if (!limpio) return []
  const lineas: string[] = []
  let actual = ''
  for (const palabra of limpio.split(' ')) {
    let resto = palabra
    while (fuente.widthOfTextAtSize(resto, tamano) > ancho) {
      let corte = resto.length - 1
      while (corte > 1 && fuente.widthOfTextAtSize(resto.slice(0, corte), tamano) > ancho) corte--
      if (actual) {
        lineas.push(actual)
        actual = ''
      }
      lineas.push(resto.slice(0, corte))
      resto = resto.slice(corte)
    }
    const candidato = actual ? `${actual} ${resto}` : resto
    if (fuente.widthOfTextAtSize(candidato, tamano) > ancho) {
      lineas.push(actual)
      actual = resto
    } else actual = candidato
  }
  if (actual) lineas.push(actual)
  return lineas
}

function unaLinea(texto: string, fuente: PDFFont, tamano: number, ancho: number): string {
  const s = limpiar(texto).trim()
  if (!s || fuente.widthOfTextAtSize(s, tamano) <= ancho) return s
  let corte = s.length
  while (corte > 1 && fuente.widthOfTextAtSize(`${s.slice(0, corte)}…`, tamano) > ancho) corte--
  return `${s.slice(0, Math.max(corte, 1))}…`
}

function direccion(d: any): string | null {
  if (!d) return null
  const depto = d.departamento as string | undefined
  const distrito = depto ? distritosDe(depto).find((v) => v.codigo === d.distrito)?.valor : undefined
  const municipio = depto ? municipiosDe(depto).find((v) => v.codigo === d.municipio)?.valor : undefined
  const partes = [d.complemento, distrito, municipio, depto ? valorCatalogo('CAT-012', depto) : undefined]
  return partes.filter(Boolean).join(', ') || null
}

const nombreDocumento = (codigo: unknown) =>
  vacio(codigo) ? null : (valorCatalogo('CAT-022', String(codigo)) ?? String(codigo))

interface Trazo {
  alto: number
  dibujar: (page: PDFPage, yArriba: number) => void
}

const espacio = (alto: number): Trazo => ({ alto, dibujar() {} })

function textoLineas(
  lineas: string[],
  fuente: PDFFont,
  tam: number,
  alinear: 'izquierda' | 'centro' = 'izquierda',
): Trazo {
  const paso = tam + 1.7
  return {
    alto: lineas.length * paso,
    dibujar(page, yArriba) {
      lineas.forEach((l, i) => {
        const w = fuente.widthOfTextAtSize(l, tam)
        const x = alinear === 'centro' ? MARGEN_X + (CONTENIDO - w) / 2 : MARGEN_X
        page.drawText(l, { x, y: yArriba - tam - i * paso, size: tam, font: fuente, color: NEGRO })
      })
    },
  }
}

function texto(
  valor: string,
  fuente: PDFFont,
  tam: number,
  alinear: 'izquierda' | 'centro' = 'izquierda',
): Trazo {
  return textoLineas(partir(valor, fuente, tam, CONTENIDO), fuente, tam, alinear)
}

/**
 * Etiqueta a la izquierda y valor a la derecha. Si no caben en el ancho del rollo, la etiqueta
 * queda arriba y el valor abajo: no se recorta el dato.
 */
function fila(etiqueta: string, valor: string, fuente: PDFFont, tam = 6.2): Trazo {
  const der = limpiar(valor)
  const wDer = der ? fuente.widthOfTextAtSize(der, tam) : 0
  const wIzq = fuente.widthOfTextAtSize(limpiar(etiqueta), tam)
  if (wIzq + wDer + 6 > CONTENIDO) {
    return grupo([texto(etiqueta, fuente, tam), texto(der || '-', fuente, tam)])
  }
  return filaEnLinea(etiqueta, der, fuente, tam, wDer)
}

function filaEnLinea(
  etiqueta: string,
  der: string,
  fuente: PDFFont,
  tam: number,
  wDer: number,
): Trazo {
  const paso = tam + 2
  return {
    alto: paso,
    dibujar(page, yArriba) {
      const izq = unaLinea(etiqueta, fuente, tam, Math.max(16, CONTENIDO - wDer - 4))
      const y = yArriba - tam
      if (izq) page.drawText(izq, { x: MARGEN_X, y, size: tam, font: fuente, color: NEGRO })
      if (der) {
        page.drawText(der, {
          x: MARGEN_X + CONTENIDO - wDer,
          y,
          size: tam,
          font: fuente,
          color: NEGRO,
        })
      }
    },
  }
}

function regla(): Trazo {
  return {
    alto: 5,
    dibujar(page, yArriba) {
      const y = yArriba - 2.4
      page.drawLine({
        start: { x: MARGEN_X, y },
        end: { x: MARGEN_X + CONTENIDO, y },
        thickness: 0.6,
        color: NEGRO,
      })
    },
  }
}

function aviso(lineas: string[], fuente: PDFFont): Trazo {
  const tam = 6.4
  const paso = tam + 1.8
  const alto = lineas.length * paso + 5
  return {
    alto,
    dibujar(page, yArriba) {
      page.drawRectangle({
        x: MARGEN_X,
        y: yArriba - alto,
        width: CONTENIDO,
        height: alto,
        color: NEGRO,
      })
      lineas.forEach((l, i) => {
        const s = limpiar(l)
        const w = fuente.widthOfTextAtSize(s, tam)
        page.drawText(s, {
          x: MARGEN_X + (CONTENIDO - w) / 2,
          y: yArriba - 2.6 - tam - i * paso,
          size: tam,
          font: fuente,
          color: BLANCO,
        })
      })
    },
  }
}

function bandaTotal(etiqueta: string, valor: string, fuente: PDFFont): Trazo {
  const tam = 8
  const alto = tam + 7
  return {
    alto,
    dibujar(page, yArriba) {
      page.drawRectangle({
        x: MARGEN_X,
        y: yArriba - alto,
        width: CONTENIDO,
        height: alto,
        color: NEGRO,
      })
      const y = yArriba - alto + (alto - tam) / 2 + 0.4
      page.drawText(limpiar(etiqueta), {
        x: MARGEN_X + 3,
        y,
        size: tam,
        font: fuente,
        color: BLANCO,
      })
      const v = limpiar(valor)
      const w = fuente.widthOfTextAtSize(v, tam)
      page.drawText(v, {
        x: MARGEN_X + CONTENIDO - w - 3,
        y,
        size: tam,
        font: fuente,
        color: BLANCO,
      })
    },
  }
}

function codigoQr(url: string): Trazo {
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  const n = qr.getModuleCount()
  const lado = Math.min(CONTENIDO - 8, 98)
  const m = lado / n
  const alto = lado + 4
  return {
    alto,
    dibujar(page, yArriba) {
      const x0 = MARGEN_X + (CONTENIDO - lado) / 2
      const y0 = yArriba - 1
      for (let f = 0; f < n; f++) {
        for (let c = 0; c < n; c++) {
          if (!qr.isDark(f, c)) continue
          page.drawRectangle({
            x: x0 + c * m,
            y: y0 - (f + 1) * m,
            width: m + 0.08,
            height: m + 0.08,
            color: NEGRO,
          })
        }
      }
    },
  }
}

function firmas(receptor: string | null, emisor: string | null, fuente: PDFFont): Trazo {
  const tam = 6
  const bloque = (nombre: string | null) => 16 + tam + 2 + (nombre ? tam + 2 : 0)
  const alto = bloque(receptor) + bloque(emisor) + 4
  const dibujarUna = (page: PDFPage, y: number, etiqueta: string, nombre: string | null) => {
    const yLinea = y - 11
    page.drawLine({
      start: { x: MARGEN_X + 8, y: yLinea },
      end: { x: MARGEN_X + CONTENIDO - 8, y: yLinea },
      thickness: 0.7,
      color: NEGRO,
    })
    const et = limpiar(etiqueta)
    const w = fuente.widthOfTextAtSize(et, tam)
    page.drawText(et, {
      x: MARGEN_X + (CONTENIDO - w) / 2,
      y: yLinea - tam - 2,
      size: tam,
      font: fuente,
      color: NEGRO,
    })
    if (!nombre) return
    const nom = unaLinea(nombre, fuente, tam, CONTENIDO)
    const wn = fuente.widthOfTextAtSize(nom, tam)
    page.drawText(nom, {
      x: MARGEN_X + (CONTENIDO - wn) / 2,
      y: yLinea - tam - 2 - (tam + 2),
      size: tam,
      font: fuente,
      color: NEGRO,
    })
  }
  return {
    alto,
    dibujar(page, yArriba) {
      dibujarUna(page, yArriba, 'Firma del receptor', receptor)
      dibujarUna(page, yArriba - bloque(receptor), 'Firma del emisor', emisor)
    },
  }
}

function grupo(partes: Trazo[]): Trazo {
  const vivos = partes.filter((p) => p.alto > 0)
  return {
    alto: vivos.reduce((s, p) => s + p.alto, 0),
    dibujar(page, yArriba) {
      let y = yArriba
      for (const p of vivos) {
        p.dibujar(page, y)
        y -= p.alto
      }
    },
  }
}

/** Montos de la línea, tal cual vienen en el ítem. No se multiplica cantidad por precio. */
const COLUMNAS_MONTO: Array<[clave: string, etiqueta: string]> = [
  ['ventaGravada', 'Gravada'],
  ['ventaExenta', 'Exenta'],
  ['ventaNoSuj', 'No sujeta'],
  ['noGravado', 'No afecto'],
  ['compra', 'Compra'],
  ['exportaciones', 'Export.'],
  ['valor', 'Valor'],
  ['montoSujetoGrav', 'Sujeto'],
  ['ivaRetenido', 'IVA ret.'],
]

function montoDeItem(it: any): string {
  const partes = COLUMNAS_MONTO.filter(([k]) => typeof it[k] === 'number' && Number(it[k]) !== 0)
  if (partes.length === 0) {
    const cero = COLUMNAS_MONTO.find(([k]) => typeof it[k] === 'number')
    return cero ? dinero(it[cero[0]]) : ''
  }
  if (partes.length === 1) return dinero(it[partes[0]![0]])
  return partes.map(([k, et]) => `${et} ${dinero(it[k])}`).join('  ')
}

function itemDosLineas(it: any, indice: number, normal: PDFFont, negrita: PDFFont): Trazo {
  const n = it.numItem ?? it.noItem ?? indice + 1
  const codigo = it.codigo ? `[${it.codigo}] ` : ''
  const desc = unaLinea(`${n}. ${codigo}${it.descripcion ?? ''}`, negrita, 6.4, CONTENIDO)
  const unidad =
    it.uniMedida == null ? '' : (valorCatalogo('CAT-014', it.uniMedida) ?? String(it.uniMedida))
  const cant = it.cantidad == null ? '' : numero(it.cantidad)
  const precio =
    it.precioUni != null ? dinero(it.precioUni) : it.valorUni != null ? dinero(it.valorUni) : ''
  const descuento =
    typeof it.montoDescu === 'number' && it.montoDescu !== 0 ? `desc ${dinero(it.montoDescu)}` : ''
  const izq = [cant, unidad, precio ? `x ${precio}` : '', descuento].filter(Boolean).join(' ')
  return grupo([
    texto(desc, negrita, 6.4),
    fila(izq || ' ', montoDeItem(it), normal, 6),
    espacio(1.5),
  ])
}

/** Filas del resumen que se imprimen si el campo existe. `siHay` omite el cero. */
const FILAS_RESUMEN: Array<[clave: string, etiqueta: string, modo: 'siempre' | 'siHay']> = [
  ['totalNoSuj', 'Total no sujetas', 'siempre'],
  ['totalExenta', 'Total exentas', 'siempre'],
  ['totalGravada', 'Total gravadas', 'siempre'],
  ['exportacion', 'Exportaciones', 'siHay'],
  ['totalCompra', 'Total de operaciones', 'siempre'],
  ['subTotalVentas', 'Suma de operaciones', 'siempre'],
  ['descuNoSuj', 'Desc. global no sujetas', 'siHay'],
  ['descuExenta', 'Desc. global exentas', 'siHay'],
  ['descuGravada', 'Desc. global gravadas', 'siHay'],
  ['descu', 'Descuento global', 'siHay'],
  // Misma posición que el PDF de página: el tributo (IVA del CCF) va antes del subtotal y del monto.
  ['@tributos', '', 'siHay'],
  ['subTotal', 'Sub-Total', 'siempre'],
  ['ivaPerci', 'IVA percibido', 'siHay'],
  ['ivaRete', 'IVA retenido', 'siHay'],
  ['reteRenta', 'Retención renta', 'siHay'],
  ['totalIva', 'IVA 13%', 'siHay'],
  ['montoTotalOperacion', 'Monto total de la operación', 'siempre'],
  ['totalNoGravado', 'Cargos / abonos no afectos', 'siHay'],
  ['saldoFavor', 'Saldo a favor', 'siHay'],
  ['totalIvaRetenido', 'Total IVA retenido', 'siempre'],
  ['valorTotal', 'Total de la donación', 'siempre'],
]

const FINALES: Array<[clave: string, etiqueta: string]> = [
  ['totalPagar', 'TOTAL A PAGAR'],
  ['total', 'TOTAL'],
  ['valorTotal', 'TOTAL DONACIÓN'],
  ['montoTotalOperacion', 'MONTO TOTAL'],
]

function identificador(etiqueta: string, valor: unknown, negrita: PDFFont, normal: PDFFont): Trazo[] {
  const mostrado = vacio(valor) ? '-' : String(valor)
  return [texto(etiqueta, negrita, 6), texto(mostrado, normal, 5.6)]
}

function selloDe(archivo: Dte & { selloRecibido?: string | null }): string {
  if (archivo.selloRecibido) return archivo.selloRecibido
  const id = archivo.identificacion
  if (id.tipoContingencia || id.tipoOperacion === 2) return 'Pendiente (documento emitido en contingencia)'
  return 'Pendiente'
}

function paginar(
  trazos: Trazo[],
  continuar: () => Trazo,
  pdf: PDFDocument,
  normal: PDFFont,
): void {
  const paginas: Trazo[][] = []
  let actual: Trazo[] = []
  let usado = 0
  const cerrar = () => {
    if (actual.length) paginas.push(actual)
    actual = []
    usado = 0
  }
  for (const t of trazos) {
    if (t.alto <= 0) continue
    if (usado > 0 && usado + t.alto > TOPE_PAGINA) cerrar()
    if (actual.length === 0 && paginas.length > 0) {
      const h = continuar()
      actual.push(h)
      usado += h.alto
    }
    actual.push(t)
    usado += t.alto
  }
  cerrar()
  if (!paginas.length) paginas.push([espacio(40)])
  paginas.forEach((grupoPagina, i) => {
    const alto = grupoPagina.reduce((s, t) => s + t.alto, 0) + MARGEN_Y * 2 + 9
    const page = pdf.addPage([ANCHO_TICKET_PT, alto])
    let y = alto - MARGEN_Y
    for (const t of grupoPagina) {
      t.dibujar(page, y)
      y -= t.alto
    }
    const pie = `Página ${i + 1} de ${paginas.length}`
    const w = normal.widthOfTextAtSize(pie, 5.5)
    page.drawText(pie, {
      x: (ANCHO_TICKET_PT - w) / 2,
      y: 3.2,
      size: 5.5,
      font: normal,
      color: NEGRO,
    })
  })
}

/**
 * PDF de un ticket de 58 mm. Una página por tramo del rollo: el ancho es siempre 58 mm y el alto
 * depende del contenido. El QR y las firmas quedan al final.
 */
export async function generarTicketTermico(
  archivo: Dte & { selloRecibido?: string | null },
  opciones: OpcionesTicket = {},
): Promise<Uint8Array> {
  const tipo = tipoDeDocumento(archivo)
  const id = archivo.identificacion
  const nombre = NOMBRES_DTE[tipo] ?? tipo
  const pdf = await PDFDocument.create()
  const normal = await pdf.embedFont(StandardFonts.Helvetica)
  const negrita = await pdf.embedFont(StandardFonts.HelveticaBold)
  pdf.setTitle(`${nombre} ${id.codigoGeneracion}`)
  pdf.setProducer(opciones.productor ?? 'Open Factura')

  const trazos: Trazo[] = []
  const add = (...t: Trazo[]) => trazos.push(...t)

  if (id.ambiente === '00') {
    add(aviso(['DOCUMENTO DE PRUEBA', 'SIN VALIDEZ LEGAL'], negrita), espacio(4))
  }
  if (id.tipoContingencia || id.tipoOperacion === 2) add(aviso(['EMITIDO EN CONTINGENCIA'], negrita), espacio(4))

  add(
    texto('DOCUMENTO TRIBUTARIO ELECTRÓNICO', negrita, 6.2, 'centro'),
    texto(nombre.toUpperCase(), negrita, 8, 'centro'),
    texto(`Ver. ${id.version}`, normal, 6, 'centro'),
    espacio(3),
  )

  const e = archivo.emisor ?? {}
  if (e.nombreComercial || e.nombre) {
    add(texto(String(e.nombreComercial ?? e.nombre), negrita, 7.2, 'centro'))
    if (e.nombreComercial && e.nombre && e.nombreComercial !== e.nombre) {
      add(texto(String(e.nombre), normal, 6, 'centro'))
    }
  }
  const actividad = e.descActividad as string | undefined
  if (actividad) add(texto(actividad, normal, 5.6, 'centro'))
  if (e.nit || e.numDocumento) add(fila('NIT', String(e.nit ?? e.numDocumento), normal))
  if (!vacio(e.nrc)) add(fila('NRC', String(e.nrc), normal))
  const dir = direccion(e.direccion)
  if (dir) add(texto(dir, normal, 5.6, 'centro'))
  const contacto = [e.telefono, e.correo].filter((v) => !vacio(v)).join(' · ')
  if (contacto) add(texto(contacto, normal, 5.6, 'centro'))

  add(espacio(2), regla())
  add(...identificador('Código de Generación', id.codigoGeneracion, negrita, normal))
  if (id.numeroControl !== undefined) {
    add(...identificador('Número de Control', id.numeroControl, negrita, normal))
  }
  add(...identificador('Sello de Recepción', selloDe(archivo), negrita, normal))
  if (id.tipoModelo) {
    add(fila('Modelo de Facturación', valorCatalogo('CAT-003', id.tipoModelo as number) ?? String(id.tipoModelo), normal))
  }
  if (id.tipoOperacion) {
    add(fila('Tipo de Transmisión', valorCatalogo('CAT-004', id.tipoOperacion as number) ?? String(id.tipoOperacion), normal))
  }
  const fecha = (id.fecEmi ?? id.fTransmision) as string | undefined
  const hora = (id.horEmi ?? id.hTransmision) as string | undefined
  add(fila('Fecha y hora de generación', [fecha, hora].filter(Boolean).join(' ') || '-', normal))

  // Sin receptor (consumidor final) no se imprime la sección, igual que el PDF de página.
  const r = archivo.receptor ?? archivo.sujetoExcluido ?? null
  if (r) {
    add(regla(), texto('Receptor', negrita, 6.4))
    if (!vacio(r.nombre)) add(texto(String(r.nombre), negrita, 6.4))
    if (r.nit && !r.numDocumento) add(fila('NIT', String(r.nit), normal))
    else if (r.tipoDocumento || r.numDocumento) {
      add(fila(nombreDocumento(r.tipoDocumento) ?? 'Documento', vacio(r.numDocumento) ? '-' : String(r.numDocumento), normal))
    }
    if (!vacio(r.nrc)) add(fila('NRC', String(r.nrc), normal))
  }

  const tercero = archivo.ventaTercero
  if (tercero) {
    add(regla(), texto('Venta a cuenta de terceros', negrita, 6.2))
    if (tercero.nit) add(fila('NIT', String(tercero.nit), normal))
    if (tercero.nombre) add(texto(String(tercero.nombre), normal, 6))
  }
  const relacionados = (archivo.documentoRelacionado ?? []) as any[]
  if (relacionados.length) {
    add(regla(), texto('Documentos relacionados', negrita, 6.2))
    for (const d of relacionados) {
      const linea = [NOMBRES_DTE[d.tipoDocumento as keyof typeof NOMBRES_DTE] ?? d.tipoDocumento, d.numeroDocumento ?? d.codigoGeneracion, d.fechaEmision]
        .filter((v) => !vacio(v))
        .join(' · ')
      add(texto(linea, normal, 5.6))
    }
  }

  const cuerpo = archivo.cuerpoDocumento ?? archivo.detalleDTE
  const items: any[] = Array.isArray(cuerpo) ? cuerpo : []
  if (items.length) {
    add(regla(), texto('Detalle', negrita, 6.4), espacio(1))
    items.forEach((it, i) => add(itemDosLineas(it, i, normal, negrita)))
  } else if (cuerpo && typeof cuerpo === 'object') {
    const pares: Array<[string, unknown]> = [
      ['Valor de las operaciones', cuerpo.valorOperaciones],
      ['IVA', cuerpo.iva],
      ['Comisión', cuerpo.comision],
      ['Valor líquido a pagar', cuerpo.liquidoApagar],
    ]
    const filas = pares.filter(([, v]) => typeof v === 'number')
    if (filas.length) {
      add(regla(), texto('Liquidación', negrita, 6.4))
      for (const [et, v] of filas) add(fila(et, dinero(v), normal))
    }
  }

  const res = archivo.resumen ?? null
  if (res) {
    const final = FINALES.find(([k]) => typeof res[k] === 'number')
    add(regla())
    for (const [clave, etiqueta, modo] of FILAS_RESUMEN) {
      if (clave === '@tributos') {
        for (const t of res.tributos ?? []) {
          add(fila(String(t.descripcion ?? t.codigo ?? 'Tributo'), dinero(t.valor), normal))
        }
        continue
      }
      if (final && clave === final[0]) continue
      const v = res[clave]
      if (typeof v !== 'number') continue
      if (modo === 'siHay' && v === 0) continue
      add(fila(etiqueta, dinero(v), normal))
    }
    if (final) add(espacio(2), bandaTotal(final[1], dinero(res[final[0]]), negrita))
    if (res.totalLetras) add(espacio(2), texto(String(res.totalLetras), normal, 5.6, 'centro'))
    if (res.condicionOperacion) {
      const condicion = valorCatalogo('CAT-016', res.condicionOperacion) ?? String(res.condicionOperacion)
      add(fila('Condición de la operación', condicion, normal))
    }
    if (!vacio(res.observaciones)) add(texto(String(res.observaciones), normal, 5.6))
  }

  const ext = archivo.extension as Record<string, unknown> | null | undefined
  const nombreReceptor = typeof ext?.nombRecibe === 'string' ? ext.nombRecibe : null
  const nombreEmisor = typeof ext?.nombEntrega === 'string' ? ext.nombEntrega : null
  const pie: Trazo[] = [regla(), espacio(2)]
  if (fecha && (id.ambiente === '00' || id.ambiente === '01')) {
    const url = urlConsultaPublica(id.ambiente, id.codigoGeneracion, fecha)
    const tamUrl = 4.6
    pie.push(
      codigoQr(url),
      textoLineas(partirEnCortes(url, normal, tamUrl, CONTENIDO), normal, tamUrl, 'centro'),
      espacio(2),
    )
  }
  pie.push(firmas(nombreReceptor, nombreEmisor, normal))
  add(grupo(pie))

  const continuar = () =>
    grupo([
      texto(nombre.toUpperCase(), negrita, 6.5, 'centro'),
      texto(String(id.numeroControl ?? id.codigoGeneracion), normal, 5.5, 'centro'),
      regla(),
    ])
  paginar(trazos, continuar, pdf, normal)
  return pdf.save()
}
