import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { construirCreditoFiscal, construirFactura, urlConsultaPublica, type Dte } from '../src'
import { ANCHO_TICKET_PT, generarTicketTermico } from '../src/pdf'
import { contribuyente, ctx } from './fixtures'

const A4_ANCHO = 595.28

/** pdf-lib escribe el texto de Helvetica como cadenas hexadecimales (`<...>` Tj). */
function flujos(bytes: Uint8Array): string[] {
  const crudo = Buffer.from(bytes)
  const latin = crudo.toString('latin1')
  const salida: string[] = []
  for (const marca of latin.matchAll(/stream\r?\n/g)) {
    const inicio = (marca.index ?? 0) + marca[0].length
    const fin = latin.indexOf('endstream', inicio)
    if (fin < 0) continue
    let datos = crudo.subarray(inicio, fin)
    if (datos[datos.length - 1] === 0x0a) datos = datos.subarray(0, -1)
    if (datos[datos.length - 1] === 0x0d) datos = datos.subarray(0, -1)
    try {
      salida.push(inflateSync(datos).toString('latin1'))
    } catch {
      // Metadatos u otros flujos que no van comprimidos.
    }
  }
  return salida
}

function hexAWinAnsi(hex: string): string {
  let out = ''
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16))
  return out
}

function cadenasPdf(bytes: Uint8Array): string[] {
  const cadenas: string[] = []
  for (const flujo of flujos(bytes)) {
    if (!flujo.includes(' Tj')) continue
    for (const m of flujo.matchAll(/<([0-9A-Fa-f]+)>/g)) cadenas.push(hexAWinAnsi(m[1]!))
  }
  return cadenas
}

const textoDe = (bytes: Uint8Array) => cadenasPdf(bytes).join('\n')

/** Rectángulos rellenos. El QR se dibuja como muchos de ellos. */
const rectangulos = (bytes: Uint8Array) =>
  flujos(bytes).reduce((n, flujo) => n + (flujo.match(/\nh\nf\n/g)?.length ?? 0), 0)

const factura = (extra: Parameters<typeof ctx>[1] = {}) =>
  construirFactura(ctx(1, extra), {
    receptor: { tipoDocumento: '13', numDocumento: '01234567-8', nombre: 'Juan Pérez' },
    items: [
      { descripcion: 'Café molido 340 g', cantidad: 2, precioUni: 4.25 },
      { descripcion: 'Pan dulce', cantidad: 3, precioUni: 0.75 },
    ],
  })

describe('ticket térmico de 58 mm', () => {
  it('es un rollo de 58 mm en blanco y negro, con identificadores, QR y firmas', async () => {
    const dte = factura()
    const sello = '2026SELLOFICTICIO00000000000000000000'
    const bytes = await generarTicketTermico({ ...dte, selloRecibido: sello })
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(1)
    expect(doc.getProducer()).toBe('Open Factura')
    const pagina = doc.getPage(0)
    expect(pagina.getWidth()).toBeCloseTo(ANCHO_TICKET_PT, 2)
    expect(pagina.getWidth()).toBeLessThan(A4_ANCHO / 2)
    expect(pagina.getHeight()).toBeGreaterThan(pagina.getWidth())
    expect(pagina.getHeight()).toBeLessThan(900)

    const texto = textoDe(bytes)
    const id = dte.identificacion
    expect(texto).toContain('DOCUMENTO DE PRUEBA')
    expect(texto).toContain('SIN VALIDEZ LEGAL')
    expect(texto).toContain('FACTURA')
    expect(texto).toContain(id.codigoGeneracion)
    expect(texto).toContain(id.numeroControl!)
    expect(texto).toContain(sello)
    expect(texto).toContain('Código de Generación')
    expect(texto).toContain('Número de Control')
    expect(texto).toContain('Sello de Recepción')
    expect(texto).toContain('Juan Pérez')
    expect(texto).toContain('DUI')
    expect(texto).toContain('Café molido 340 g')
    expect(texto).toContain('Pan dulce')
    expect(texto).toContain(`$${dte.resumen.totalPagar.toFixed(2)}`)
    expect(texto).toContain(dte.resumen.totalLetras)
    expect(texto).toContain('Firma del receptor')
    expect(texto).toContain('Firma del emisor')
    // La URL cabe en varias líneas del rollo; al unirlas es la de consulta pública.
    expect(texto.replaceAll('\n', '')).toContain(
      urlConsultaPublica(id.ambiente, id.codigoGeneracion, id.fecEmi!),
    )
    // El QR se dibuja módulo a módulo, no como imagen.
    expect(rectangulos(bytes)).toBeGreaterThan(80)
  })

  it('respeta el productor y no inventa un receptor ausente', async () => {
    const dte = construirFactura(ctx(), {
      items: [{ descripcion: 'Servicio de consultoría', cantidad: 1, precioUni: 113, tipoItem: 2 }],
    })
    const bytes = await generarTicketTermico(
      { ...dte, selloRecibido: 'SELLO' },
      { productor: 'Mi Plataforma' },
    )
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getProducer()).toBe('Mi Plataforma')
    const cadenas = cadenasPdf(bytes)
    expect(cadenas).not.toContain('Receptor')
    expect(cadenas).not.toContain('-')
    expect(cadenas.join('\n')).not.toContain('Consumidor')
    expect(cadenas.join('\n')).not.toContain('Juan')
    expect(cadenas).toContain('Firma del receptor')
  })

  it('en contingencia no imprime un sello que no existe', async () => {
    const dte = construirFactura(ctx(1, { contingencia: { tipo: 1 } }), {
      items: [{ descripcion: 'Agua', cantidad: 1, precioUni: 0.5 }],
    })
    const texto = textoDe(await generarTicketTermico(dte))
    expect(texto).toContain('EMITIDO EN CONTINGENCIA')
    expect(texto).toContain('Pendiente (documento emitido en contingencia)')
    expect(texto).toContain('Transmisión por contingencia')
    expect(texto).not.toMatch(/Sello de Recepción\n[0-9A-F]{20,}/)
  })

  it('en producción no marca el documento como prueba y el QR usa ambiente 01', async () => {
    const dte = construirFactura(ctx(1, { ambiente: '01' }), {
      items: [{ descripcion: 'Agua', cantidad: 1, precioUni: 0.5 }],
    })
    const texto = textoDe(await generarTicketTermico({ ...dte, selloRecibido: 'SELLOPROD' }))
    expect(texto).not.toContain('SIN VALIDEZ LEGAL')
    expect(texto).toContain('ambiente=01')
    expect(texto).toContain('SELLOPROD')
  })

  it('muestra los montos del JSON y no recalcula la línea ni el total', async () => {
    const dte = factura()
    dte.cuerpoDocumento[0].cantidad = 2
    dte.cuerpoDocumento[0].precioUni = 9.99
    dte.cuerpoDocumento[0].ventaGravada = 7.77
    dte.resumen.totalPagar = 1.23
    const texto = textoDe(await generarTicketTermico({ ...dte, selloRecibido: 'SELLO' }))
    expect(texto).toContain('$7.77')
    expect(texto).toContain('$1.23')
    expect(texto).not.toContain('$19.98')
  })

  it('pone el nombre de quien firma cuando la extensión lo trae', async () => {
    const dte = factura() as Dte
    dte.extension = {
      nombEntrega: 'Ana Emisora',
      docuEntrega: '11111111-1',
      nombRecibe: 'Luis Receptor',
      docuRecibe: '22222222-2',
    }
    const texto = textoDe(await generarTicketTermico({ ...dte, selloRecibido: 'SELLO' }))
    expect(texto).toContain('Ana Emisora')
    expect(texto).toContain('Luis Receptor')
  })

  it('en el CCF el tributo va antes del monto total y en la factura el IVA es totalIva', async () => {
    const ccf = construirCreditoFiscal(ctx(), {
      receptor: contribuyente,
      items: [{ descripcion: 'Servicio', cantidad: 1, precioUni: 42.5 }],
    })
    const textoCcf = textoDe(await generarTicketTermico({ ...ccf, selloRecibido: 'SELLOCCF' }))
    const iva = textoCcf.indexOf('Impuesto al Valor Agregado 13%')
    const sub = textoCcf.indexOf('Sub-Total')
    const monto = textoCcf.indexOf('Monto total de la operación')
    expect(iva).toBeGreaterThan(-1)
    expect(sub).toBeGreaterThan(iva)
    expect(monto).toBeGreaterThan(iva)
    expect(textoCcf).toContain('$5.53')
    expect(textoCcf).toContain('$42.50')
    expect(textoCcf).toContain('$48.03')

    const fe = construirFactura(ctx(), {
      items: [{ descripcion: 'Servicio', cantidad: 1, precioUni: 113, tipoItem: 2 }],
    })
    const textoFe = textoDe(await generarTicketTermico({ ...fe, selloRecibido: 'SELLOFE' }))
    const ivaFe = textoFe.indexOf('IVA 13%')
    const montoFe = textoFe.indexOf('Monto total de la operación')
    expect(ivaFe).toBeGreaterThan(-1)
    expect(montoFe).toBeGreaterThan(ivaFe)
    expect(textoFe).toContain(`$${Number(fe.resumen.totalIva).toFixed(2)}`)
    expect(textoFe).not.toContain('Impuesto al Valor Agregado 13%')
  })

  it('parte la URL de consulta en los separadores y no corta un segmento del código de generación', async () => {
    const codigo = '814500A0-F8D1-4C40-9E19-20F4DC79F875'
    const dte = construirFactura(ctx(1, { codigoGeneracion: codigo }), {
      items: [{ descripcion: 'Agua', cantidad: 1, precioUni: 1 }],
    })
    const bytes = await generarTicketTermico({ ...dte, selloRecibido: 'SELLO' })
    const cadenas = cadenasPdf(bytes)
    const url = urlConsultaPublica('00', codigo, dte.identificacion.fecEmi!)
    const inicio = cadenas.findIndex((c) => c.startsWith('https://'))
    expect(inicio).toBeGreaterThanOrEqual(0)
    let armada = ''
    const trozos: string[] = []
    for (let i = inicio; armada.length < url.length; i++) {
      trozos.push(cadenas[i]!)
      armada += cadenas[i]
    }
    expect(armada).toBe(url)
    for (const segmento of codigo.split('-')) {
      expect(trozos.some((t) => t.includes(segmento))).toBe(true)
    }
    expect(rectangulos(bytes)).toBeGreaterThan(80)
  })

  it('parte el rollo en varias páginas del mismo ancho cuando hay muchos ítems', async () => {
    const dte = construirFactura(ctx(), {
      items: Array.from({ length: 90 }, (_, i) => ({
        descripcion: `Ítem de prueba ${i + 1}`,
        cantidad: 1,
        precioUni: 1,
      })),
    })
    const bytes = await generarTicketTermico({ ...dte, selloRecibido: 'SELLO' })
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBeGreaterThan(1)
    for (const pagina of doc.getPages()) expect(pagina.getWidth()).toBeCloseTo(ANCHO_TICKET_PT, 2)
    expect(textoDe(bytes)).toContain('Firma del receptor')
    expect(textoDe(bytes)).toContain(`Página ${doc.getPageCount()} de ${doc.getPageCount()}`)
  })
})
