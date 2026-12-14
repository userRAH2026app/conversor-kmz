# Conversor de KMZ

Abre `conversor.html` con doble clic (Chrome o Edge). No necesita instalación ni servidor, y los datos no salen de tu equipo. Solo se usa internet para el fondo del mapa (ortofoto PNOA y mapa del IGN, u OpenStreetMap).

## Uso
1. **Abrir KMZ / KML…** (o arrastrar el archivo a la ventana).
2. **Carpetas**: indica qué carpeta va al Excel (puntos) y cuál al DXF (líneas). La app propone una asignación automática.
3. **Sistema de coordenadas**: el huso ETRS89/UTM se calcula solo, pero se puede forzar. Si las entidades cruzan de huso, la app avisa y lo proyecta todo en el huso elegido.
4. **Datos**: Empresa Propietaria y Empresa Eléctrica Usuaria (por defecto la misma), Estado Constructivo, prefijo y primer número del código (AR10001…).
5. **Reglas Tipo de Infraestructura**: patrones aplicados al nombre del punto, en orden (CR* = Cámara, ARQ D* = Doble, ARQ H* = Sencilla, 400*/220*/132*/66* = Apoyo, Poste* = Poste…). Cada regla indica el nombre que llevará en el Excel: «Correlativo» (AR10001…, solo cuentan estos) o «Del KMZ» (apoyos y postes). Se guardan en el navegador.
6. **Revisión**: tabla con todos los puntos. El Tipo de Apoyo y el Nombre se pueden cambiar en cada fila; los nombres escritos a mano se marcan como «manual» y se mantienen (bórralo para volver al automático). Las filas en rojo no tienen tipo, y hay avisos de duplicados, puntos a menos de 1 m, nombres que no coinciden con su atributo y puntos fuera del huso. Al pulsar una fila se localiza el punto en el mapa.
7. **Exportar**:
   - **Excel (.xlsx)** con el formato de «UTM ARQUETAS», ordenado por X.
   - **DXF (R12)**, en metros, con una capa por carpeta y etiquetas opcionales.

## Capas externas (WMS / WMTS)
En el apartado 6 se pega la URL del servicio y se pulsa **Leer capas**. Si la URL lleva un token, se conserva. La app lee el GetCapabilities y muestra las capas, y las que no admiten EPSG:3857 aparecen desactivadas.

Si el servidor no deja leer sus capacidades desde el navegador (CORS), la capa se añade con **Añadir a mano** escribiendo su nombre.

Cada capa se puede mostrar u ocultar, ajustar su opacidad y cambiar de orden. Se dibujan sobre la ortofoto y debajo de las entidades del KMZ. Solo sirven para ver el mapa: no se exportan.

## Archivos
- `conversor.html`, `app.js`, `styles.css`: interfaz.
- `ogc.js`: lectura de GetCapabilities WMS/WMTS y URL de las teselas.
- `core.js`: lectura del KMZ, reproyección, reglas y generación de Excel y DXF.
- `lib/`: Leaflet 1.9.4, proj4 2.23, JSZip 3.10 y ExcelJS 4.4 (licencias MIT/BSD).
