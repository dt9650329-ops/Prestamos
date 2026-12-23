import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, reauthenticateWithPopup, onAuthStateChanged, signOut, deleteUser }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, addDoc, onSnapshot, getDocs, writeBatch, arrayUnion, arrayRemove, deleteField }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBR1CcnNy4pSvLICGDYY4HNJ6Cfc7kgFPo",
  authDomain: "creditos-eaf8c.firebaseapp.com",
  projectId: "creditos-eaf8c",
  appId: "1:499725626496:web:ac519d0c8e30be1990ca65"
};

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
const app = document.getElementById("app");
const alertsEl = document.getElementById("alerts");
const modalEl = document.getElementById("modal");
const reciboEl = document.getElementById("recibo");
let reciboSt = null; // recibo abierto: { id del crédito, extra: cuota recién cobrada, titulo }

let user = null, profile = null, events = [], clients = [], credits = [], unsubs = [], tab = "clientes", confirmDel = false, err = "", q = "";
let editId = null, fotos = [], fotosUnsub = null, errShown = false, filtro = "todos";
let secciones = [], productos = [], secSel = "", catErr = "", solicitudes = [], solErr = "";

// Reglas para clasificar a los clientes (puedes ajustar estos números):
const DIAS_MORA = 15;   // si su cuota impaga más vieja tiene más de estos días, pasa a "atrasado y perdido"
const GRACIA = 1;       // días de tolerancia: cobrar 1 día tarde todavía cuenta como a tiempo
const PCT_TARDE = 0.2;  // si 20% o más de sus cuotas cobradas fueron tardías (mínimo 2), "se atrasa pero paga"

// Regla de los préstamos: a todo monto se le suma el 20 % exacto. Se paga en 26 días (cuotas diarias) o en 4 semanas (cuotas semanales).
const RECARGO = 20;     // porcentaje que se suma al monto
const REDONDEO = 50;    // las cuotas normales se suben al siguiente múltiplo de $50; la última cuota se ajusta para que el total sea exacto
const MONTOS = [100000, 150000, 200000, 250000, 300000, 350000, 400000, 450000, 500000]; // montos que se pueden prestar
const PLANES = {
  diario: { cuotas: 26, largo: "Diario: 26 cuotas", corto: "26 cuotas diarias" },
  semanal: { cuotas: 4, largo: "Semanal: 4 cuotas", corto: "4 cuotas semanales" },
  quincenal: { cuotas: 2, largo: "Quincenal: 2 cuotas", corto: "2 cuotas quincenales" }
};

// Devuelve el total a pagar (monto + 20 % exacto) y cómo se reparte en cuotas; null si el monto o el plan no son válidos.
// libre = true (solo en el formulario del cobrador): acepta cualquier monto entero entre $10.000 y $50.000.000.
function planPrestamo(monto, freq, libre = false, meses = 1) {
  const p = PLANES[freq];
  if (!p || ![1, 2].includes(meses) || (libre ? !(Number.isInteger(monto) && monto >= 10000 && monto <= 50000000) : !MONTOS.includes(monto))) return null;
  const n = p.cuotas * meses, corto = n + " " + p.corto.replace(/^\d+ /, "");
  const recargo = monto * RECARGO / 100 * meses, total = monto + recargo; // 20 % por cada mes
  const cuota = Math.ceil(total / n / REDONDEO) * REDONDEO;
  const ultima = total - cuota * (n - 1);
  const detalle = ultima === cuota ? corto + " de " + money(cuota) : corto + ": " + (n - 1) + " de " + money(cuota) + " y la última de " + money(ultima);
  return { cuotas: n, cuota, ultima, total, recargo, detalle, meses };
}

function planHtml(monto, freq, libre = false, meses = 1, fecha = "") {
  const pl = planPrestamo(monto, freq, libre, meses);
  if (!pl) return '<p class="muted" style="margin:0">Elige el monto para ver cuánto va a pagar.</p>';
  let h = '<dl class="pl"><dt>Monto prestado</dt><dd>' + money(monto) + "</dd>" +
    "<dt>Más el " + (RECARGO * meses) + " %</dt><dd>" + money(pl.recargo) + "</dd>" +
    '<dt class="tt">Total a pagar</dt><dd class="tt">' + money(pl.total) + "</dd></dl>" +
    '<p class="pc"><b>' + pl.detalle + "</b></p>";
  if (fecha) {
    const hoy = ds(new Date());
    if (fechaValida(freq, fecha, hoy, meses)) {
      const q = interesAl(monto, freq, hoy, fecha, meses);
      h += '<p class="pc">Si paga todo el <b>' + fmtKey(fecha) + "</b> (" + q.usados + " de " + q.largo + " días): interés " + money(q.interes) + ", total <b>" + money(monto + q.interes) + "</b>.</p>";
    } else h += '<p class="err">Esa fecha debe ser después de hoy y dentro del plazo.</p>';
  }
  return h;
}

// Totales de un crédito. Los créditos viejos no tienen "total": se calcula cuota × cuotas y la última cuota es igual a las demás.
const totalCredito = (c) => {
  if (c.freq === "unico") { // si se pasa de la fecha, el interés sigue subiendo hasta el 20 %
    const hoy = ds(new Date());
    return +c.monto + (c.liquidado ? +c.monto * RECARGO / 100 * (c.meses || 1) : interesAl(+c.monto, c.plan, c.desde, hoy > c.inicio ? hoy : c.inicio, c.meses || 1).interes);
  }
  return c.total != null ? +c.total : (+c.cuota || 0) * (+c.cuotas || 0);
};
const ultimaCuota = (c) => totalCredito(c) - (+c.cuota || 0) * ((+c.cuotas || 1) - 1);
function valorCuotaDe(c, k) { const s = schedule(c); return s.length && s[s.length - 1] === k ? ultimaCuota(c) : (+c.cuota || 0); }
function cobradoDe(c, pagos) { return schedule(c).reduce((a, k) => a + (pagos.includes(k) ? valorCuotaDe(c, k) : 0), 0); }

function montoForm() { const m = $("km"); return !m ? 0 : m.value === "otro" ? (+$("kmo").value.replace(/\D/g, "") || 0) : +m.value; }
function paintPlan() {
  const el = $("planBox"), m = $("km"), f = $("kf"), w = $("kmoWrap"), z = $("kz"), u = $("kfu"), meses = z ? Number(z.value) || 1 : 1;
  if (w && m) w.hidden = m.value !== "otro";
  if (f) [...f.options].forEach((o) => { o.textContent = { diario: "Diario", semanal: "Semanal", quincenal: "Quincenal" }[o.value] + ": " + (PLANES[o.value].cuotas * meses) + " cuotas"; });
  if (el && m && f) el.innerHTML = planHtml(montoForm(), f.value, true, meses, u ? u.value : "");
}
const now = new Date();
let view = { y: now.getFullYear(), m: now.getMonth() }, sel = ds(now);

const $ = (id) => document.getElementById(id);
function pad(n) { return String(n).padStart(2, "0"); }
function ds(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

// La agenda es privada de cada usuario; clientes y créditos son compartidos entre todos los cobradores.
const evCol = () => collection(db, "users", user.uid, "events");
const cliCol = () => collection(db, "clientes");
const credCol = () => collection(db, "creditos");
const fotosCol = (id) => collection(db, "clientes", id, "fotos");
const cliDoc = (id) => doc(db, "clientes", id);
const credDoc = (id) => doc(db, "creditos", id);

const myName = () => (profile && profile.name) || (user && (user.displayName || user.email)) || "";
const stamp = () => ({ actualizadoEn: Date.now(), actualizadoPor: user.uid, actualizadoPorName: myName() });
const ini = (n) => String(n || "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const fmtDate = (ms) => new Date(ms).toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" });
const who = (c) => c.actualizadoEn
  ? "Actualizado " + fmtDate(c.actualizadoEn) + (c.actualizadoPorName ? " por " + c.actualizadoPorName : "")
  : (c.creadoPorName ? "Registró " + c.creadoPorName : "");

/* ---------- vistas ---------- */
function loginView() {
  app.innerHTML = '<section class="auth"><div class="hero"><div><h1>Cobrador</h1><p>Entra con tu cuenta de Google y regístrate como cobrador. Todos los cobradores comparten la lista de clientes y créditos; tu agenda es solo tuya.</p></div>' +
    '<div class="mini"><b>Hoy</b><div><i></i>Cobrar a Juan Pérez, 9:00</div><div><i></i>Visita a María López, 15:30</div></div></div>' +
    '<div class="card" style="align-self:center"><h2 style="font-size:1.4rem">Empieza aquí</h2><p class="muted">Si es tu primera vez, te registraremos como cobrador al entrar.</p>' +
    '<button class="gbtn" data-act="google"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>Continuar con Google</button>' +
    '<p class="err" id="err">' + esc(err) + '</p></div></section>';
}

function profileForm(u, setup) {
  const n = events.length;
  let h = '<div class="card" style="max-width:560px"><h3>' + (setup ? "Regístrate como cobrador" : "Mi perfil") + "</h3>" +
    (setup ? '<p class="muted">Confirma tus datos para empezar a registrar clientes.</p>' : '<p class="muted">Hay ' + clients.length + " cliente" + (clients.length === 1 ? "" : "s") + " compartido" + (clients.length === 1 ? "" : "s") + " con todos los cobradores. Tienes " + n + " evento" + (n === 1 ? "" : "s") + " en tu agenda, que solo tú puedes ver.</p>") +
    '<form id="pf"><label for="pn">Nombre completo</label><input id="pn" required maxlength="60" value="' + esc(u.name) + '"><label>Correo de Google</label><input value="' + esc(user.email) + '" disabled>' +
    '<div class="row"><div><label for="pp">Teléfono</label><input id="pp" type="tel" maxlength="20" value="' + esc(u.phone) + '"></div><div><label for="pc">Ciudad</label><input id="pc" maxlength="40" value="' + esc(u.city) + '"></div></div>' +
    '<label for="pb">Zona o ruta de cobro</label><textarea id="pb" maxlength="300">' + esc(u.bio) + '</textarea><p class="err" id="perr"></p>' +
    '<div class="acts"><button class="btn">' + (setup ? "Registrarme como cobrador" : "Guardar cambios") + '</button><button type="button" class="btn ghost" data-act="out">Cerrar sesión</button></div></form>';
  if (!setup) {
    h += confirmDel
      ? '<p style="margin-top:20px"><b>¿Eliminar tu cuenta?</b> Se borrarán tu perfil y tu agenda. Los clientes y créditos son compartidos y se conservan para los demás cobradores.</p><div class="acts" style="margin-top:8px"><button class="btn danger" data-act="del-yes">Sí, eliminar</button><button class="btn ghost" data-act="del-no">Cancelar</button></div>'
      : '<p style="margin-top:20px"><button class="btn ghost" data-act="del">Eliminar mi cuenta</button></p>';
  }
  return h + "</div>";
}

function shell() {
  const u = profile;
  const photo = user.photoURL ? '<img src="' + esc(user.photoURL) + '" alt="" referrerpolicy="no-referrer">' : esc(ini(u.name));
  let h = '<div class="top"><div class="av" aria-hidden="true">' + photo + '</div><div class="sp"><h2>Hola, ' + esc(u.name.split(" ")[0]) + "</h2><small>" + esc(u.city || user.email) + "</small></div></div>" +
    '<div class="tabs" role="tablist"><button role="tab" data-tab="clientes" aria-selected="' + (tab === "clientes") + '">Clientes</button><button role="tab" data-tab="solicitudes" aria-selected="' + (tab === "solicitudes") + '">Solicitudes</button><button role="tab" data-tab="agenda" aria-selected="' + (tab === "agenda") + '">Agenda</button><button role="tab" data-tab="catalogo" aria-selected="' + (tab === "catalogo") + '">Catálogo</button><button role="tab" data-tab="perfil" aria-selected="' + (tab === "perfil") + '">Perfil</button></div>';
  if (tab === "clientes") {
    h += clientsView();
  } else if (tab === "agenda") {
    h += '<div class="main"><div class="card" id="cal"></div><div class="card"><h3 id="dayTitle" style="text-transform:capitalize"></h3><div id="evList"></div>' +
      '<form id="evForm" style="margin-top:12px;border-top:1px solid var(--line);padding-top:4px"><label for="et">Nuevo evento</label><input id="et" required maxlength="80" placeholder="Ej. Reunión con cliente">' +
      '<div class="row"><div><label for="eh">Hora</label><input id="eh" type="time" required value="09:00"></div><div><label for="er">Recordatorio</label><select id="er"><option value="">Sin recordatorio</option><option value="0">A la hora</option><option value="10">10 min antes</option><option value="30">30 min antes</option><option value="60">1 hora antes</option><option value="1440">1 día antes</option></select></div></div>' +
      '<label for="en">Nota (opcional)</label><input id="en" maxlength="140"><p style="margin:12px 0 0"><button class="btn">Guardar evento</button></p></form></div></div>';
  } else if (tab === "solicitudes") h += solView();
  else if (tab === "catalogo") h += catalogView();
  else h += profileForm(u, false);
  app.innerHTML = h;
  if (tab === "catalogo") paintCatalog();
  paintSolicitudes();
  if (tab === "agenda") { paintCal(); paintDay(); } else if (tab === "clientes") paintClients();
}

function paintCal() {
  const el = $("cal"); if (!el) return;
  const { y, m } = view, off = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate(), today = ds(new Date());
  const title = new Date(y, m, 1).toLocaleDateString("es-CO", { month: "long", year: "numeric" });
  let h = '<div class="mh"><h3>' + esc(title) + '</h3><div class="nav"><button data-nav="-1" aria-label="Mes anterior">‹</button><button data-nav="0" aria-label="Ir a hoy">•</button><button data-nav="1" aria-label="Mes siguiente">›</button></div></div><div class="grid">';
  ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].forEach((d) => { h += '<div class="wd">' + d + "</div>"; });
  for (let i = 0; i < off; i++) h += "<div></div>";
  for (let d = 1; d <= days; d++) {
    const k = y + "-" + pad(m + 1) + "-" + pad(d), has = events.some((e) => e.date === k) || dueOn(k).length > 0;
    h += '<button class="day' + (k === today ? " today" : "") + (k === sel ? " sel" : "") + (has ? " has" : "") + '" data-day="' + k + '" aria-label="' + d + (has ? ", con eventos" : "") + '">' + d + "</button>";
  }
  el.innerHTML = h + "</div>";
}

function remindText(r) {
  if (r === null || r === undefined) return "";
  if (r === 0) return "a la hora";
  return r === 1440 ? "1 día antes" : r + " min antes";
}

function paintDay() {
  const list = $("evList"); if (!list) return;
  const p = sel.split("-");
  $("dayTitle").textContent = new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
  const day = events.filter((e) => e.date === sel).sort((a, b) => (a.time < b.time ? -1 : 1));
  let h = day.length ? "" : '<p class="muted">No tienes nada agendado este día. Agrega tu primer evento abajo.</p>';
  day.forEach((e) => {
    h += '<div class="ev' + (e.done ? " done" : "") + '"><span class="t">' + esc(e.time) + '</span><div class="b">' + esc(e.title) + (e.note ? "<small>" + esc(e.note) + "</small>" : "") +
      (e.remind !== null && e.remind !== undefined ? "<small>Recordatorio: " + remindText(e.remind) + "</small>" : "") + "</div>" +
      '<button class="ic" data-done="' + e.id + '">' + (e.done ? "Reabrir" : "Listo") + '</button><button class="ic" data-rm="' + e.id + '" aria-label="Eliminar evento">✕</button></div>';
  });
  list.innerHTML = dueHtml() + lateHtml() + h;
}

const STEP = { diario: 1, semanal: 7, quincenal: 15, unico: 1 };
const money = (n) => "$" + Number(n || 0).toLocaleString("es-CO");
// WhatsApp: número del negocio y enlaces con el mensaje ya escrito (quien lo toca solo pulsa "enviar").
const WA_NEGOCIO = "573126687091", WA_NEGOCIO_TXT = "312 668 7091";
const waNum = (p) => { let d = String(p || "").replace(/\D/g, ""); if (d.length === 10 && d[0] === "3") d = "57" + d; return d.length >= 11 ? d : ""; };
const waUrl = (p, txt) => { const n = waNum(p); return n ? "https://wa.me/" + n + "?text=" + encodeURIComponent(txt) : ""; };
const phoneOf = (c) => { const cl = clients.find((x) => x.id === c.clienteId); return cl ? cl.phone : ""; };
function dayNum(k) { const p = k.split("-"); return Math.round(new Date(+p[0], +p[1] - 1, +p[2]).getTime() / 86400000); }
function isDue(c, k) {
  if (c.liquidado) return false;
  const n = dayNum(k), s = dayNum(c.inicio);
  if (n < s) return false;
  if (c.freq === "diario") {
    if ((n + 4) % 7 === 0) return false;
    let cnt = 0;
    for (let i = s; i < n; i++) if ((i + 4) % 7 !== 0) cnt++;
    return cnt < c.cuotas;
  }
  const st = STEP[c.freq], d = n - s;
  return !!st && d % st === 0 && d / st < c.cuotas;
}
function dueOn(k) { return credits.filter((c) => isDue(c, k) && ((c.pagos || []).length < c.cuotas || (c.pagos || []).includes(k))); }

const fmtKey = (k) => k.split("-").reverse().join("/");
const plural = (n, a, b) => n + " " + (n === 1 ? a : b);

// Fechas en que le toca pagar una cuota a este crédito (mismas reglas que isDue).
function schedule(c) {
  const out = [], step = STEP[c.freq], total = +c.cuotas || 0, p = String(c.inicio || "").split("-");
  if (!step || p.length !== 3) return out;
  const d = new Date(+p[0], +p[1] - 1, +p[2]);
  while (out.length < total) {
    if (c.freq !== "diario" || d.getDay() !== 0) out.push(ds(d));
    d.setDate(d.getDate() + step);
  }
  return out;
}

// Cuántas cuotas están vencidas sin pagar y cuántas se cobraron tarde.
function credStats(c, today) {
  const pagos = c.pagos || [], en = c.pagosEn || {}, vencidas = [];
  let tardias = 0, cobradas = 0;
  schedule(c).forEach((k) => {
    if (pagos.includes(k)) {
      cobradas++;
      const r = en["d" + k.replace(/-/g, "")];
      if (r && r.t && dayNum(ds(new Date(r.t))) - dayNum(k) > GRACIA) tardias++;
    } else if (k < today) vencidas.push(k);
  });
  return { vencidas: c.liquidado ? [] : vencidas, tardias, cobradas };
}

// Lista a la que pertenece un cliente: bueno, tardon, perdido, negra o sin (aún no tiene créditos).
function categoria(cl, today) {
  if (cl.listaNegra) return { cat: "negra", vencidas: 0, desde: "", tardias: 0, cobradas: 0 };
  const mine = credits.filter((c) => c.clienteId === cl.id);
  const r = { cat: "sin", vencidas: 0, desde: "", tardias: 0, cobradas: 0 };
  if (!mine.length) return r;
  mine.forEach((c) => {
    const s = credStats(c, today);
    r.vencidas += s.vencidas.length; r.tardias += s.tardias; r.cobradas += s.cobradas;
    if (s.vencidas.length && (!r.desde || s.vencidas[0] < r.desde)) r.desde = s.vencidas[0];
  });
  if (r.desde && dayNum(today) - dayNum(r.desde) > DIAS_MORA) r.cat = "perdido";
  else if (r.vencidas > 0 || (r.tardias >= 2 && r.tardias / r.cobradas >= PCT_TARDE)) r.cat = "tardon";
  else r.cat = "bueno";
  return r;
}

const CATS = { bueno: "Cliente bueno", tardon: "Se atrasa pero paga", perdido: "Atrasado y perdido", negra: "Lista negra" };
const CHIPS = [["todos", "Todos"], ["bueno", "Buenos"], ["tardon", "Se atrasan pero pagan"], ["perdido", "Atrasados y perdidos"], ["negra", "Lista negra"]];

// Marca una cuota como cobrada (o la reabre) guardando cuándo y quién la cobró.
function markPaid(c, k, paid) {
  const key = "pagosEn.d" + k.replace(/-/g, "");
  const patch = paid ? { pagos: arrayUnion(k), [key]: { t: Date.now(), por: myName() } } : { pagos: arrayRemove(k), [key]: deleteField() };
  return updateDoc(credDoc(c.id), patch).catch(() => {
    note("No se pudo registrar el cobro. Inténtalo de nuevo.");
    if (paid && reciboSt && reciboSt.id === c.id && reciboSt.extra === k) closeRecibo();
  });
}

// Liquidación anticipada: el 20 % se reparte entre los días del plan y solo se cobra el interés de los días usados.
/* ---------- pago único en una fecha (interés solo por los días usados) ---------- */
function interesAl(monto, plan, desde, k, meses = 1) {
  const a = dayNum(desde), n = dayNum(k), recargo = monto * RECARGO / 100 * meses;
  let usados = n - a, largo = (plan === "quincenal" ? 30 : 28) * meses;
  if (plan === "diario") { largo = PLANES.diario.cuotas * meses; usados = 0; for (let i = a + 1; i <= n; i++) if ((i + 4) % 7 !== 0) usados++; }
  usados = Math.max(1, Math.min(usados, largo));
  return { usados, largo, recargo, interes: Math.min(recargo, Math.ceil(recargo * usados / largo / REDONDEO) * REDONDEO) };
}
function fechaValida(plan, k, desde = ds(new Date()), meses = 1) {
  if (!k || !PLANES[plan]) return false;
  let fin = dayNum(desde), c = 0;
  if (plan !== "diario") fin += (plan === "quincenal" ? 30 : 28) * meses; else while (c < PLANES.diario.cuotas * meses) if ((++fin + 4) % 7 !== 0) c++;
  return dayNum(k) > dayNum(ds(new Date())) && dayNum(k) <= fin;
}
function creditoUnico(monto, plan, fecha, desde = ds(new Date()), meses = 1) {
  const total = monto + interesAl(monto, plan, desde, fecha, meses).interes;
  return { freq: "unico", cuotas: 1, cuota: total, total, inicio: fecha, plan, desde, meses };
}
function planTxt(c) { return (c.freq === "unico" ? "pago único el " + fmtKey(c.inicio) : money(c.cuota) + " " + esc(c.freq)) + ((c.meses || 1) === 2 ? ", 2 meses" : "") + (c.prenda === "con" ? ", con prenda" : c.prenda === "sin" ? ", sin prenda" : ""); }

// Fecha que el cliente escogió en su página (llega en la nota de la solicitud).
function fuHtml(s) {
  const m = String(s.nota || "").match(/Piensa pagar todo el (\d\d)\/(\d\d)\/(\d{4})/);
  const k = m ? m[3] + "-" + m[2] + "-" + m[1] : "", v = fechaValida(s.freq, k, ds(new Date()), s.meses || 1) ? k : "";
  return '<label for="sf-' + s.id + '">Paga todo en una fecha (opcional)</label><input id="sf-' + s.id + '" type="date" value="' + v + '">' +
    (v ? "<small>Si apruebas hoy, ese día paga " + money(creditoUnico(+s.monto, s.freq, v, ds(new Date()), s.meses || 1).total) + ". Déjalo vacío para cobrar por cuotas.</small>" : "");
}

async function fijarFecha(id) {
  const c = credits.find((x) => x.id === id), k = $("rfu") ? $("rfu").value : "";
  if (!c || c.liquidado || (c.pagos || []).length) return;
  const plan = c.plan || c.freq, desde = c.desde || ds(new Date(c.createdAt || Date.now()));
  const err = (m) => { const e = $("rerr"); if (e) e.textContent = m; };
  if (!+c.monto || !fechaValida(plan, k, desde, c.meses || 1)) return err("Elige una fecha después de hoy y dentro del plazo del préstamo.");
  const u = creditoUnico(+c.monto, plan, k, desde, c.meses || 1);
  if (!confirm("¿" + c.clienteName + " paga todo el " + fmtKey(k) + ": " + money(u.total) + "? Esto reemplaza las cuotas.")) return;
  try { await updateDoc(credDoc(id), u); } catch (e) { err("No se pudo guardar. Inténtalo de nuevo."); }
}

function liqData(c, k) {
  if (c.freq === "unico") {
    const monto = +c.monto, q = interesAl(monto, c.plan, c.desde, k, c.meses || 1);
    return { ...q, descuento: q.recargo - q.interes, aPagar: monto + q.interes, pagado: 0, saldo: monto + q.interes };
  }
  const total = totalCredito(c), monto = +c.monto || total / (1 + RECARGO / 100), recargo = Math.max(0, total - monto);
  const pagos = c.pagos || [], pagado = Math.min(total, schedule(c).length ? cobradoDe(c, pagos) : (+c.cuota || 0) * pagos.length);
  const n = dayNum(k), s0 = dayNum(c.inicio);
  let largo, usados = 0;
  if (c.freq === "diario") { largo = +c.cuotas || 1; for (let i = s0; i <= n; i++) if ((i + 4) % 7 !== 0) usados++; }
  else { const p = c.freq === "quincenal" ? 15 : 7; largo = (+c.cuotas || 1) * p; usados = n - s0 + (c.freq === "semanal" || c.freq === "quincenal" ? p : 1); } // semanal: cuenta desde el préstamo, una semana antes del primer cobro
  usados = Math.max(1, Math.min(usados, largo));
  const interes = Math.min(recargo, Math.ceil(recargo * usados / largo / REDONDEO) * REDONDEO);
  const aPagar = monto + interes;
  return { usados, largo, interes, recargo, descuento: recargo - interes, aPagar, pagado, saldo: Math.max(0, aPagar - pagado) };
}

function liqBox(c) {
  if (c.liquidado || reciboSt.extra || (c.pagos || []).length >= c.cuotas) return "";
  const L = liqData(c, ds(new Date()));
  return '<p class="muted" style="margin:10px 0 0"><b>Si liquida hoy</b> (día ' + L.usados + " de " + L.largo + "): interés " + money(L.interes) + " de " + money(L.recargo) + ", descuento " + money(L.descuento) + ". Paga " + money(L.saldo) + ' hoy.</p>' +
    '<div class="acts"><button class="btn" data-r="liq">Registrar liquidación</button></div>' +
    ((c.pagos || []).length ? "" : '<label for="rfu">¿Quedó de pagar todo en una fecha?</label><input id="rfu" type="date" value="' + (c.freq === "unico" ? c.inicio : "") + '"><div class="acts"><button class="btn ghost" data-r="fu">Guardar fecha de pago</button></div>');
}

async function liquidar(id) {
  const c = credits.find((x) => x.id === id); if (!c || c.liquidado) return;
  const k = ds(new Date()), L = liqData(c, k);
  if (!confirm("¿Registrar que " + (c.clienteName || "el cliente") + " liquida hoy pagando " + money(L.saldo) + "? Se le descuentan " + money(L.descuento) + " de interés.")) return;
  try {
    await updateDoc(credDoc(id), { liquidado: { fecha: k, pago: L.saldo, interes: L.interes, descuento: L.descuento, por: myName(), t: Date.now() } });
    note("Crédito liquidado.");
  } catch (e) { note("No se pudo registrar la liquidación. Inténtalo de nuevo."); }
}

function cobrarAtrasada(id) {
  const c = credits.find((x) => x.id === id); if (!c) return;
  if (c.freq === "unico") return liquidar(id);
  const v = credStats(c, ds(new Date())).vencidas;
  if (v.length) { markPaid(c, v[0], true); showRecibo(c.id, v[0]); }
}

/* ---------- recibo de pago / saldo ---------- */
// Arma los datos del recibo. "Valor Venta" es lo que debe pagar en total (cuota × cuotas).
function reciboData(c, st) {
  const pagos = st.extra && !(c.pagos || []).includes(st.extra) ? (c.pagos || []).concat(st.extra) : (c.pagos || []);
  const cuota = +c.cuota || 0, cuotas = +c.cuotas || 0, pagadas = pagos.length;
  const lq = c.liquidado, total = totalCredito(c) - (lq ? +lq.descuento || 0 : 0), pagado = lq ? total : Math.min(total, schedule(c).length ? cobradoDe(c, pagos) : cuota * pagadas), rest = lq ? 0 : Math.max(0, cuotas - pagadas);
  const atr = credStats({ ...c, pagos }, ds(new Date())).vencidas.length;
  const estado = lq ? { t: "Liquidado el " + fmtKey(lq.fecha) + (c.freq === "unico" ? "" : " (pagó antes)"), ok: true } : rest === 0 ? { t: "Pagado completo", ok: true } : atr ? { t: "Atrasado: debe " + plural(atr, "cuota", "cuotas"), ok: false } : { t: "Al día", ok: true };
  return {
    titulo: st.titulo, nombre: c.clienteName || "", estado,
    items: [
      ["Fecha", ds(new Date())], ["", ""], ["Fecha Venta", c.createdAt ? ds(new Date(c.createdAt)) : c.inicio],
      ["Valor Venta", money(total)], ["Valor Pagado", money(pagado)], ["Cuotas Pagadas", String(pagadas)],
      ["Cuotas Restantes", String(rest)], ["Cuotas Atrasadas", String(atr)], ["Sanción", money(0)], ["Nuevo Saldo", money(total - pagado)]
    ]
  };
}

const RECIBO_ICONO = '<svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><rect x="4" y="28" width="7" height="12" fill="#222"/><rect x="14" y="22" width="7" height="18" fill="#222"/><rect x="24" y="26" width="7" height="14" fill="#222"/><rect x="34" y="16" width="7" height="24" fill="#222"/><polyline points="4,22 16,13 25,17 40,5" fill="none" stroke="#2f6fb5" stroke-width="3"/><text x="3" y="13" font-size="15" font-weight="700" fill="#222" font-family="Arial,sans-serif">$</text></svg>';

function waRecibo(c, d) {
  const g = (k) => (d.items.find((x) => x[0] === k) || ["", ""])[1];
  const txt = "Hola " + d.nombre + ", este es tu " + d.titulo + " (" + g("Fecha") + "):\n" +
    "Valor Venta: " + g("Valor Venta") + "\nValor Pagado: " + g("Valor Pagado") + "\nCuotas Pagadas: " + g("Cuotas Pagadas") + "\nCuotas Restantes: " + g("Cuotas Restantes") +
    "\nCuotas Atrasadas: " + g("Cuotas Atrasadas") + "\nNuevo Saldo: " + g("Nuevo Saldo") + "\nEstado: " + d.estado.t + "\nCualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".";
  const u = waUrl(phoneOf(c), txt);
  return u ? '<a class="btn" href="' + esc(u) + '" target="_blank" rel="noopener" style="text-decoration:none;display:inline-block">Enviar por WhatsApp</a>' : "";
}

function paintRecibo() {
  if (!reciboSt) return;
  const c = credits.find((x) => x.id === reciboSt.id);
  if (!c) { closeRecibo(); return; }
  const d = reciboData(c, reciboSt);
  const rows = d.items.map(([a, b], i) => i === 1
    ? '<div class="rw nm"><b>' + esc(d.nombre) + "</b></div>"
    : '<div class="rw"><span>' + esc(a) + "</span><b>" + esc(b) + "</b></div>").join("");
  reciboEl.innerHTML = '<div class="sheet rsheet" role="dialog" aria-modal="true" aria-label="' + esc(d.titulo) + '">' +
    '<div class="rc"><div class="rh">' + RECIBO_ICONO + "<span>" + esc(d.titulo) + "</span></div>" + rows +
    '<div class="rs ' + (d.estado.ok ? "ok" : "mal") + '">' + esc(d.estado.t) + "</div></div>" +
    liqBox(c) + '<div class="acts">' + waRecibo(c, d) + '<button class="btn" data-r="share">Compartir imagen</button><button class="btn ghost" data-r="close">Cerrar</button></div>' +
    '<p class="err" id="rerr" role="alert"></p></div>';
}

function showRecibo(id, extra) {
  reciboSt = { id, extra: extra || null, titulo: extra ? "Recibo de Pago" : "Estado de Cuenta" };
  reciboEl.hidden = false; document.body.classList.add("lock");
  paintRecibo();
}

function closeRecibo() {
  reciboSt = null; reciboEl.innerHTML = ""; reciboEl.hidden = true;
  if (!editId) document.body.classList.remove("lock");
}

// Dibuja el recibo como imagen (igual que en pantalla) para mandarlo por WhatsApp.
function reciboCanvas(d) {
  const W = 640, P = 32, L = 46, S = 2, H = 140 + d.items.length * L + 110;
  const cv = document.createElement("canvas"); cv.width = W * S; cv.height = H * S;
  const x = cv.getContext("2d"); x.scale(S, S);
  const F = '"Source Sans 3", Arial, sans-serif';
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  x.fillStyle = "#222";
  [[0, 14], [22, 24], [44, 18], [66, 34]].forEach(([dx, h]) => x.fillRect(P + dx, 76 - h, 14, h));
  x.strokeStyle = "#2f6fb5"; x.lineWidth = 5; x.beginPath(); x.moveTo(P, 48); x.lineTo(P + 26, 34); x.lineTo(P + 52, 42); x.lineTo(P + 80, 20); x.stroke();
  x.fillStyle = "#14232B"; x.textBaseline = "middle"; x.font = "600 34px " + F; x.fillText(d.titulo, P + 112, 46);
  x.fillStyle = "#333"; x.fillRect(0, 92, W, 3);
  let y = 135;
  d.items.forEach(([a, b], i) => {
    if (i === 1) {
      let fs = 32; x.font = "700 " + fs + "px " + F;
      while (x.measureText(d.nombre).width > W - 2 * P && fs > 16) { fs -= 2; x.font = "700 " + fs + "px " + F; }
      x.fillStyle = "#14232B"; x.fillText(d.nombre, P, y);
    } else {
      x.font = "400 28px " + F; x.fillStyle = "#444"; x.fillText(a, P, y);
      x.font = "600 28px " + F; x.fillStyle = "#14232B"; x.fillText(b, W / 2, y);
    }
    y += L;
  });
  y += 4;
  x.fillStyle = d.estado.ok ? "#0F6B6B" : "#B3362E";
  if (x.roundRect) { x.beginPath(); x.roundRect(P, y, W - 2 * P, 64, 14); x.fill(); } else x.fillRect(P, y, W - 2 * P, 64);
  x.fillStyle = "#fff"; x.textAlign = "center"; x.font = "700 30px " + F; x.fillText(d.estado.t, W / 2, y + 33);
  return cv;
}

async function compartirRecibo() {
  const c = reciboSt && credits.find((x) => x.id === reciboSt.id); if (!c) return;
  const d = reciboData(c, reciboSt), err = (m) => { const e = $("rerr"); if (e) e.textContent = m; };
  err("");
  try {
    const blob = await new Promise((res) => reciboCanvas(d).toBlob(res, "image/png"));
    if (!blob) throw new Error("png");
    const nombre = "Recibo " + (d.nombre.normalize("NFD").replace(/[^A-Za-z0-9 ]+/g, "").trim() || "cliente") + " " + ds(new Date()) + ".png";
    const file = new File([blob], nombre, { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: d.titulo }); return; }
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nombre;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) { if (e && e.name !== "AbortError") err("No se pudo compartir la imagen. Inténtalo de nuevo."); }
}

function lateHtml() {
  if (sel !== ds(new Date())) return "";
  const rows = credits.map((c) => ({ c, v: credStats(c, sel).vencidas })).filter((x) => x.v.length);
  if (!rows.length) return "";
  let h = '<h3 style="font-size:1.05rem;margin:12px 0 0">Atrasados (' + rows.length + ")</h3>";
  rows.forEach(({ c, v }) => {
    h += '<div class="ev"><div class="b"><b>' + esc(c.clienteName) + "</b><small>" + (c.freq === "unico" ? "Debía pagar el " + fmtKey(c.inicio) + ". Hoy debe " + money(totalCredito(c)) : "Debe " + plural(v.length, "cuota", "cuotas") + " desde " + fmtKey(v[0])) + '</small></div><button class="ic" data-rec="' + c.id + '">Saldo</button><button class="ic" data-late="' + c.id + '">Cobrar atrasada</button></div>';
  });
  return h;
}
function dueHtml() {
  const due = dueOn(sel);
  if (!due.length) return "";
  let h = '<h3 style="font-size:1.05rem;margin:4px 0 0">A cobrar (' + due.length + ")</h3>";
  due.forEach((c) => {
    const paid = (c.pagos || []).includes(sel);
    h += '<div class="ev' + (paid ? " done" : "") + '"><div class="b"><b>' + esc(c.clienteName) + "</b><small>" + (c.freq === "unico" ? "Paga todo: " + money(totalCredito(c)) : "Cuota " + money(valorCuotaDe(c, sel)) + ", paga " + esc(c.freq)) + "</small></div>" +
      '<button class="ic" data-rec="' + c.id + '">Saldo</button><button class="ic" data-pay="' + c.id + '">' + (paid ? "Reabrir" : "Cobrado") + "</button></div>";
  });
  return h;
}

function creditForm() {
  return '<div class="card"><h3>Abrir crédito</h3><form id="credForm"><label for="kc">Cliente</label><select id="kc"></select>' +
    '<div id="newCli"><label for="kn">Nombre del cliente nuevo</label><input id="kn" maxlength="60"><div class="row"><div><label for="kp">Teléfono</label><input id="kp" type="tel" maxlength="20"></div><div><label for="kb">Barrio</label><input id="kb" maxlength="40"></div></div></div>' +
    '<div class="row"><div><label for="km">Monto prestado</label><select id="km" required><option value="">Elige el monto</option>' + MONTOS.map((m) => '<option value="' + m + '">' + money(m) + "</option>").join("") + '<option value="otro">Otro monto…</option></select></div><div><label for="kf">¿Cómo paga?</label><select id="kf"><option value="diario">' + PLANES.diario.largo + '</option><option value="semanal">' + PLANES.semanal.largo + '</option><option value="quincenal">' + PLANES.quincenal.largo + "</option></select></div></div>" +
    '<div id="kmoWrap" hidden><label for="kmo">Monto manual ($)</label><input id="kmo" type="text" inputmode="numeric" placeholder="Ej. 275.000"></div>' +
    '<div class="row"><div><label for="kz">Plazo</label><select id="kz"><option value="1">1 mes (20 %)</option><option value="2">2 meses (20 % por mes)</option></select></div><div><label for="kpr">Prenda</label><select id="kpr" required><option value="">Elige</option><option value="con">Con prenda</option><option value="sin">Sin prenda</option></select></div></div>' +
    '<label for="kfu">Paga todo en una fecha (opcional)</label><input id="kfu" type="date">' +
    '<div class="plan" id="planBox" aria-live="polite"></div>' +
    '<label for="ki">Primer cobro</label><input id="ki" type="date" required value="' + ds(new Date()) + '">' +
    '<p class="err" id="kerr"></p><p style="margin:12px 0 0"><button class="btn">Abrir crédito</button></p></form></div>';
}

function paintCredits() {
  const el = $("credList"); if (!el) return;
  const done = (c) => c.liquidado || (c.pagos || []).length >= c.cuotas;
  const act = credits.filter((c) => !done(c)), paid = credits.filter(done);
  const row = (c, fin) => '<div class="ev"><div class="b"><b>' + esc(c.clienteName) + "</b><small>" + (fin ? (c.liquidado ? "Liquidó el " + fmtKey(c.liquidado.fecha) + (c.freq === "unico" ? "" : " pagando antes") : "Pagó las " + c.cuotas + " cuotas") : (c.pagos || []).length + " de " + c.cuotas + " cuotas cobradas") + ", " + planTxt(c) + ". Total " + money(totalCredito(c) - (c.liquidado ? +c.liquidado.descuento || 0 : 0)) + "</small>" +
    (c.creadoPorName ? "<small>Abrió " + esc(c.creadoPorName) + "</small>" : "") + '</div><button class="ic" data-rec="' + c.id + '">Saldo</button></div>';
  el.innerHTML = '<p class="muted" style="margin:0 0 4px">Activos (' + act.length + ")</p>" + (act.length ? act.map((c) => row(c, false)).join("") : '<p class="muted">No hay créditos activos.</p>') +
    '<p class="muted" style="margin:16px 0 4px">Ya pagaron (' + paid.length + ")</p>" + (paid.length ? paid.map((c) => row(c, true)).join("") : '<p class="muted">Aún nadie ha terminado de pagar.</p>');
}

function paintCredSelect() {
  const sl = $("kc"); if (!sl) return;
  const cur = sl.value;
  sl.innerHTML = '<option value="">Cliente nuevo</option>' + clients.slice().sort((a, b) => a.name.localeCompare(b.name, "es")).map((c) => '<option value="' + c.id + '">' + esc(c.name) + (c.listaNegra ? " (lista negra)" : "") + "</option>").join("");
  if (cur && clients.some((c) => c.id === cur)) sl.value = cur;
  $("newCli").style.display = sl.value ? "none" : "";
}

function clientsView() {
  return '<div class="main"><div style="display:grid;gap:16px;align-content:start"><div class="card"><h3>Clientes</h3><label for="cq">Buscar</label><input id="cq" placeholder="Nombre o teléfono" value="' + esc(q) + '"><div class="chips" id="chips"></div><div id="cliList" style="margin-top:8px"></div></div><div class="card"><h3>Créditos</h3><div id="credList"></div></div></div>' +
    '<div style="display:grid;gap:16px"><div class="card"><h3>Nuevo cliente</h3><form id="cliForm"><label for="cn">Nombre completo</label><input id="cn" required maxlength="60">' +
    '<div class="row"><div><label for="cp">Teléfono</label><input id="cp" type="tel" maxlength="20"></div><div><label for="cb">Barrio</label><input id="cb" maxlength="40"></div></div>' +
    '<label for="ca">Dirección</label><input id="ca" maxlength="100"><label for="cno">Nota (opcional)</label><input id="cno" maxlength="140">' +
    '<p style="margin:12px 0 0"><button class="btn">Guardar cliente</button></p></form></div>' + creditForm() + "</div></div>";
}

function cavHtml(c, big) {
  return '<div class="cav' + (big ? " big" : "") + '"' + (big ? ' id="mav"' : ' aria-hidden="true"') + ">" + (c.foto ? '<img src="' + esc(c.foto) + '" alt="">' : esc(ini(c.name))) + "</div>";
}

function tagHtml(c, info) {
  if (info.cat === "sin") return "";
  let extra = "";
  if (info.cat === "negra") extra = c.motivoNegra ? "Motivo: " + c.motivoNegra : "";
  else if (info.vencidas) extra = "Debe " + plural(info.vencidas, "cuota", "cuotas") + " desde " + fmtKey(info.desde);
  else if (info.cat === "tardon") extra = "Pagó tarde " + info.tardias + " de " + plural(info.cobradas, "cuota", "cuotas");
  return '<div><span class="tag t-' + info.cat + '"><i></i>' + CATS[info.cat] + "</span></div>" + (extra ? "<small>" + esc(extra) + "</small>" : "");
}

function paintClientList() {
  const list = $("cliList"); if (!list) return;
  const s = q.trim().toLowerCase(), today = ds(new Date()), info = new Map();
  clients.forEach((c) => info.set(c.id, categoria(c, today)));
  const count = (k) => k === "todos" ? clients.length : clients.filter((c) => info.get(c.id).cat === k).length;
  $("chips").innerHTML = CHIPS.map(([k, t]) => '<button type="button" class="chip" data-f="' + k + '" aria-pressed="' + (filtro === k) + '">' + t + " (" + count(k) + ")</button>").join("");
  const rows = clients.filter((c) => (filtro === "todos" || info.get(c.id).cat === filtro) && (!s || (c.name + " " + (c.phone || "")).toLowerCase().includes(s))).sort((a, b) => a.name.localeCompare(b.name, "es"));
  let h = rows.length ? "" : '<p class="muted">' + (!clients.length ? "Aún no tienes clientes. Agrega el primero." : filtro !== "todos" && !s ? "Nadie en esta lista por ahora." : "Ningún cliente coincide con tu búsqueda.") + "</p>";
  rows.forEach((c) => {
    const place = [c.address, c.barrio].filter(Boolean).join(", "), meta = who(c);
    h += '<div class="ev" data-cperfil="' + c.id + '">' + cavHtml(c, false) + '<div class="b"><b><button type="button" class="nm" data-cperfil="' + c.id + '">' + esc(c.name) + "</button></b>" + tagHtml(c, info.get(c.id)) + (place ? "<small>" + esc(place) + "</small>" : "") +
      (c.phone ? '<small>' + (waUrl(c.phone, "Hola " + c.name + ", te escribimos de Servi Crédito. ¿Cómo estás? Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".") ? '<a href="' + esc(waUrl(c.phone, "Hola " + c.name + ", te escribimos de Servi Crédito. ¿Cómo estás? Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".")) + '" target="_blank" rel="noopener">' + esc(c.phone) + '</a>' : esc(c.phone)) + ' · <a href="tel:' + esc(c.phone) + '">Llamar</a></small>' : "") + (c.note ? "<small>" + esc(c.note) + "</small>" : "") +
      (meta ? "<small>" + esc(meta) + "</small>" : "") + "</div>" +
      '<button class="ic" data-cedit="' + c.id + '">Editar</button>' +
      (c.creadoPor === user.uid ? '<button class="ic" data-crm="' + c.id + '" aria-label="Eliminar cliente">✕</button>' : "") + "</div>";
  });
  list.innerHTML = h;
}

function paintClients() {
  paintClientList();
  paintCredSelect(); paintCredits(); paintPlan();
}

/* ---------- solicitudes de los clientes ---------- */
function solView() {
  return '<div class="card"><h3>Solicitudes</h3><p class="muted" style="margin:4px 0 0">Préstamos que piden los clientes desde su página. Al aprobar, se abre el crédito con la regla del ' + RECARGO + ' %.</p>' +
    '<p class="err" id="solerr" role="alert"></p><div id="solList"></div></div>';
}

function solCard(s) {
  const pl = planPrestamo(+s.monto, s.freq, true, s.meses || 1), cl = clients.find((c) => c.id === s.clienteUid), tel = s.telefono || (cl && cl.phone) || "";
  const dia = new Date(); dia.setDate(dia.getDate() + ({ semanal: 7, quincenal: 15 }[s.freq] || 1));
  const wa = waUrl(tel, "Hola " + s.nombre + ", te escribimos de Servi Crédito por tu solicitud de " + money(s.monto) + ". Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".");
  return '<div class="sol"><div class="sh"><b>' + esc(s.nombre) + "</b>" + (cl && cl.listaNegra ? '<span class="tag t-negra"><i></i>Lista negra</span>' : "") + "</div>" +
    "<small>" + (tel ? '<a href="tel:' + esc(tel) + '">' + esc(tel) + "</a>" : "Sin teléfono") + (wa ? ' · <a href="' + esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : "") + "</small>" +
    (s.direccion ? "<small>" + esc(s.direccion) + "</small>" : "") +
    "<div style=\"margin-top:6px\">Pide <b style=\"display:inline\">" + money(s.monto) + "</b>, pago " + esc(s.freq) + ((s.meses || 1) === 2 ? ", 2 meses" : "") + (s.prenda === "con" ? ", con prenda" : s.prenda === "sin" ? ", sin prenda" : "") + "</div>" +
    (pl ? "<small>Total a pagar " + money(pl.total) + ": " + esc(pl.detalle) + "</small>"
        : '<small style="color:var(--danger)">Esta solicitud no sigue la regla (monto válido y pago diario, semanal o quincenal). Puedes rechazarla.</small>') +
    (s.nota ? "<small>Nota: " + esc(s.nota) + "</small>" : "") +
    "<small>Pedida el " + new Date(s.creadoEn || 0).toLocaleDateString("es-CO") + "</small>" +
    (pl ? '<label for="si-' + s.id + '">Primer cobro</label><input id="si-' + s.id + '" type="date" value="' + ds(dia) + '">' : "") +
    (pl ? fuHtml(s) : "") +
    '<div class="acts" style="margin-top:10px">' + (pl ? '<button class="btn" data-solok="' + s.id + '">Aprobar y abrir crédito</button>' : "") +
    '<button class="btn ghost" data-solno="' + s.id + '">Rechazar</button></div></div>';
}

function paintSolicitudes() {
  const pend = solicitudes.filter((s) => s.estado === "pendiente").sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
  const tb = document.querySelector('[data-tab="solicitudes"]');
  if (tb) tb.innerHTML = "Solicitudes" + (pend.length ? ' <span class="bdg">' + pend.length + "</span>" : "");
  const el = $("solList"); if (!el) return;
  $("solerr").textContent = solErr;
  const rev = solicitudes.filter((s) => s.estado !== "pendiente").sort((a, b) => (b.revisadaEn || b.creadoEn || 0) - (a.revisadaEn || a.creadoEn || 0)).slice(0, 15);
  el.innerHTML = '<p class="muted" style="margin:14px 0 0">Pendientes (' + pend.length + ")</p>" +
    (pend.length ? pend.map(solCard).join("") : '<p class="muted" style="margin:6px 0 0">No hay solicitudes por revisar.</p>') +
    '<p class="muted" style="margin:18px 0 0">Revisadas</p>' +
    (rev.length ? rev.map((s) => '<div class="ev"><div class="b"><b>' + esc(s.nombre) + "</b><small>" + money(s.monto) + ", " + esc(s.freq) + (s.revisadaPorName ? ". Revisó " + esc(s.revisadaPorName) : "") + (s.motivo ? ". " + esc(s.motivo) : "") + '</small></div><span class="est ' + esc(s.estado) + '">' + esc(String(s.estado || "").replace(/^./, (c) => c.toUpperCase())) + "</span></div>").join("")
      : '<p class="muted" style="margin:6px 0 0">Aún no has revisado ninguna.</p>');
}

async function aprobarSolicitud(id) {
  const s = solicitudes.find((x) => x.id === id); if (!s || s.estado !== "pendiente") return;
  const meses = s.meses || 1, pl = planPrestamo(+s.monto, s.freq, true, meses);
  if (!pl) { note("Esta solicitud no sigue la regla de préstamos."); return; }
  const cl = clients.find((c) => c.id === s.clienteUid);
  if (cl && cl.listaNegra) { note("Este cliente está en la lista negra. Quítalo de ahí para aprobar el crédito."); return; }
  const inp = $("si-" + id), inicio = inp ? inp.value : "";
  if (!inicio) { note("Elige la fecha del primer cobro."); return; }
  const fu = $("sf-" + id) ? $("sf-" + id).value : "";
  if (fu && !fechaValida(s.freq, fu, ds(new Date()), meses)) { note("La fecha de pago único debe ser después de hoy y dentro del plazo."); return; }
  const u = fu ? creditoUnico(+s.monto, s.freq, fu, ds(new Date()), meses) : null;
  if (!confirm("¿Aprobar " + money(s.monto) + " para " + s.nombre + "? Pagará " + money(u ? u.total : pl.total) + (u ? " el " + fmtKey(fu) : "") + ".")) return;
  try {
    const b = writeBatch(db), cref = doc(credCol());
    if (!cl) b.set(cliDoc(s.clienteUid), { name: s.nombre, phone: s.telefono || "", barrio: "", address: s.direccion || "", note: "", createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName(), origen: "solicitud" });
    b.set(cref, { clienteId: s.clienteUid, clienteName: s.nombre, monto: +s.monto, cuota: pl.cuota, cuotas: pl.cuotas, total: pl.total, freq: s.freq, meses, prenda: s.prenda || "", inicio, ...u, pagos: [], createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName(), solicitudId: id });
    b.update(doc(db, "solicitudes", id), { estado: "aprobada", creditoId: cref.id, revisadaPor: user.uid, revisadaPorName: myName(), revisadaEn: Date.now() });
    await b.commit();
    const msg = "Hola " + s.nombre + ", aprobamos tu solicitud de " + money(s.monto) + ". Con el " + (RECARGO * meses) + " % pagas en total " + money(pl.total) + ": " + pl.detalle + ", desde el " + inicio.split("-").reverse().join("/") + ". Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".";
    note("Solicitud aprobada. Crédito abierto para " + s.nombre + ".", waUrl(s.telefono || (cl && cl.phone), u ? "Hola " + s.nombre + ", aprobamos tu solicitud de " + money(s.monto) + ". Pagas todo el " + fmtKey(fu) + ": " + money(u.total) + "." : msg), "Avisar por WhatsApp");
  } catch (e) { note("No se pudo aprobar la solicitud. Revisa tu conexión y las reglas de Firestore."); }
}

async function rechazarSolicitud(id) {
  const s = solicitudes.find((x) => x.id === id); if (!s || s.estado !== "pendiente") return;
  const m = prompt("Motivo del rechazo (opcional)", ""); if (m === null) return;
  try {
    await updateDoc(doc(db, "solicitudes", id), { estado: "rechazada", motivo: m.trim().slice(0, 140), revisadaPor: user.uid, revisadaPorName: myName(), revisadaEn: Date.now() });
    const msg = "Hola " + s.nombre + ", por ahora no pudimos aprobar tu solicitud de " + money(s.monto) + "." + (m.trim() ? " Motivo: " + m.trim() + "." : "") + " Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".";
    note("Solicitud rechazada.", waUrl(s.telefono, msg), "Avisar por WhatsApp");
  } catch (e) { note("No se pudo rechazar la solicitud. Revisa tu conexión y las reglas de Firestore."); }
}

/* ---------- catálogo (compartido entre cobradores) ---------- */
function catalogView() {
  return '<div class="card"><h3>Catálogo</h3><p class="err" id="caterr" role="alert"></p><div class="chips" id="secChips"></div>' +
    '<form id="secForm" class="addsec"><input id="sn" required maxlength="40" placeholder="Nueva sección" aria-label="Nombre de la nueva sección"><button class="btn">Agregar</button></form></div>' +
    '<div class="card" id="secBox" style="margin-top:16px" hidden><div class="mh"><h3 id="secName" style="text-transform:none"></h3><div id="secActs" style="display:flex;gap:6px"></div></div><div class="prods" id="prodGrid"></div>' +
    '<form id="prodForm" style="margin-top:16px;border-top:1px solid var(--line)"><label for="pdn">Nuevo producto</label><input id="pdn" required maxlength="60" placeholder="Nombre">' +
    '<label for="pdp">Precio</label><input id="pdp" type="text" inputmode="numeric" required>' +
    '<label for="pdm">Precio por curvas y docenas (opcional)</label><input id="pdm" type="text" inputmode="numeric">' +
    '<label for="pdr">Referencia (opcional)</label><input id="pdr" maxlength="40">' +
    '<label for="pdt">Tallas y cantidades (opcional)</label><input id="pdt" maxlength="120" placeholder="38:2, 39:1, 40:3">' +
    '<label for="pdi">Foto (opcional)</label><input id="pdi" type="file" accept="image/*"><p style="margin:12px 0 0"><button class="btn">Guardar producto</button></p></form></div>';
}

function paintCatalog() {
  const chips = $("secChips"); if (!chips) return;
  const porNombre = (a, b) => a.name.localeCompare(b.name, "es");
  const secs = secciones.slice().sort(porNombre);
  if (!secs.some((s) => s.id === secSel)) secSel = secs.length ? secs[0].id : "";
  $("caterr").textContent = catErr;
  chips.innerHTML = secs.length
    ? secs.map((s) => '<button type="button" class="chip" data-sec="' + s.id + '" aria-pressed="' + (s.id === secSel) + '">' + esc(s.name) + "</button>").join("")
    : '<span class="muted">Aún no hay secciones. Crea la primera.</span>';
  const s = secs.find((x) => x.id === secSel);
  $("secBox").hidden = !s;
  if (!s) return;
  $("secName").textContent = s.name;
  $("secActs").innerHTML = (s.creadoPor === user.uid || s.creadoPor === "luisa") ? '<button class="ic" data-secren="' + s.id + '">Renombrar</button><button class="ic" data-secrm="' + s.id + '">Eliminar</button>' : "";
  const list = productos.filter((p) => p.seccionId === s.id).sort(porNombre);
  $("prodGrid").innerHTML = list.length ? list.map((p) => '<div class="prod">' +
    (p.foto ? '<button type="button" class="phb" data-prph="' + p.id + '" aria-label="Ver foto"><img src="' + esc(p.foto) + '" alt="' + esc(p.name) + '"></button>' : '<div class="nofoto">Sin foto</div>') +
    "<b>" + esc(p.name) + "</b>" + (p.referencia ? "<small>Ref. " + esc(p.referencia) + "</small>" : "") + "<span>" + money(p.precio) + "</span>" + (p.precioDocena ? "<small>Docenas: " + money(p.precioDocena) + "</small>" : "") + (p.tallas ? "<small>Tallas: " + esc(p.tallas) + "</small>" : "") +
    ((p.creadoPor === user.uid || p.creadoPor === "luisa") ? '<div><button class="ic" data-pred="' + p.id + '">Editar</button> <button class="ic" data-prrm="' + p.id + '" aria-label="Eliminar producto">✕</button></div>' : "") +
    "</div>").join("") : '<p class="muted">Esta sección está vacía.</p>';
}

function catFail() {
  catErr = "No se pudo cargar el catálogo. Revisa tu conexión y las reglas de Firestore.";
  paintCatalog();
}

async function catalogClick(d) {
  const fail = () => note("No se pudo guardar el cambio en el catálogo.");
  if (d.sec) { secSel = d.sec; paintCatalog(); }
  else if (d.secren) {
    const s = secciones.find((x) => x.id === d.secren); if (!s) return;
    const n = (prompt("Nuevo nombre de la sección", s.name) || "").trim().slice(0, 40);
    if (n) updateDoc(doc(db, "catalogo", s.id), { name: n }).catch(fail);
  } else if (d.secrm) {
    const list = productos.filter((p) => p.seccionId === d.secrm);
    if (!confirm("¿Eliminar esta sección? (" + plural(list.length, "producto", "productos") + ")")) return;
    const refs = list.map((p) => doc(db, "productos", p.id)).concat(doc(db, "catalogo", d.secrm));
    try {
      for (let i = 0; i < refs.length; i += 400) {
        const b = writeBatch(db);
        refs.slice(i, i + 400).forEach((r) => b.delete(r));
        await b.commit();
      }
    } catch (e) { fail(); }
  } else if (d.pred) {
    const p = productos.find((x) => x.id === d.pred); if (!p) return;
    const n = prompt("Nombre del producto", p.name); if (n === null) return;
    const v = prompt("Precio (solo números)", p.precio); if (v === null) return;
    const t = prompt("Tallas y cantidades (ej. 38:2, 39:1)", p.tallas || ""); if (t === null) return;
    const m = prompt("Precio por curvas y docenas (vacío si no aplica)", p.precioDocena || ""); if (m === null) return;
    const num = v.replace(/\D/g, "");
    updateDoc(doc(db, "productos", p.id), { name: n.trim().slice(0, 60) || p.name, precio: num ? +num : p.precio, tallas: t.trim().slice(0, 120), precioDocena: +m.replace(/\D/g, "") || 0 }).catch(fail);
  } else if (d.prrm) {
    if (confirm("¿Eliminar este producto?")) deleteDoc(doc(db, "productos", d.prrm)).catch(fail);
  } else if (d.prph) {
    const p = productos.find((x) => x.id === d.prph); if (p) showLb(p.foto, document.body);
  }
}

/* ---------- editar cliente y fotos ---------- */
function loadImg(file) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file), i = new Image();
    i.onload = () => { URL.revokeObjectURL(u); res(i); };
    i.onerror = () => { URL.revokeObjectURL(u); rej(new Error("img")); };
    i.src = u;
  });
}

// Reduce la foto para que quepa en Firestore (máx. ~1 MB por documento) y no gaste datos del celular.
async function shrink(file, side, q0) {
  const img = await loadImg(file);
  const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, w, h); cx.drawImage(img, 0, 0, w, h);
  let ql = q0, out = cv.toDataURL("image/jpeg", ql);
  while (out.length > 700000 && ql > 0.35) { ql -= 0.1; out = cv.toDataURL("image/jpeg", ql); }
  return out;
}

function paintMav() {
  const c = clients.find((x) => x.id === editId), el = $("mav"); if (!c || !el) return;
  el.innerHTML = c.foto ? '<img src="' + esc(c.foto) + '" alt="Foto de perfil">' : esc(ini(c.name));
}

function paintFotos() {
  const el = $("gal"); if (!el) return;
  el.innerHTML = fotos.length
    ? fotos.map((p) => '<div class="ph"><button type="button" class="phb" data-ph="' + p.id + '" aria-label="Ver foto"><img src="' + esc(p.data) + '" alt="Foto del cliente"></button><button type="button" class="ic x" data-phrm="' + p.id + '" aria-label="Eliminar foto">✕</button></div>').join("")
    : '<p class="muted" style="grid-column:1/-1;margin:0">Aún no hay fotos.</p>';
}

function paintXcred() {
  const el = $("xcred"); if (!el || !editId) return;
  const mine = credits.filter((c) => c.clienteId === editId), today = ds(new Date());
  el.innerHTML = mine.length ? mine.map((c) => {
    const n = (c.pagos || []).length, v = credStats(c, today).vencidas;
    return '<div class="ev"><div class="b"><b>Préstamo ' + money(c.monto) + "</b><small>" + (n >= c.cuotas ? "Pagó las " + c.cuotas + " cuotas" : n + " de " + c.cuotas + " cuotas cobradas") + ", " + planTxt(c) + ". Total " + money(totalCredito(c)) + "</small>" +
      (v.length ? '<small style="color:var(--danger)">Debe ' + plural(v.length, "cuota", "cuotas") + " desde " + fmtKey(v[0]) + "</small>" : "") + "</div>" +
      '<button type="button" class="ic" data-rec="' + c.id + '">Saldo</button>' +
      (v.length ? '<button type="button" class="ic" data-late="' + c.id + '">Cobrar atrasada</button>' : "") +
      (c.creadoPor === user.uid ? '<button type="button" class="ic" data-krm="' + c.id + '" aria-label="Eliminar crédito">✕</button>' : "") + "</div>";
  }).join("") : '<p class="muted" style="margin:0">Todavía no tiene créditos.</p>';
}

function paintXneg() {
  const el = $("xneg"), c = clients.find((x) => x.id === editId); if (!el || !c) return;
  const st = c.listaNegra ? "1" : "0";
  if (el.dataset.s === st) return; // no repintar si no cambió, para no borrar lo que se está escribiendo
  el.dataset.s = st;
  el.innerHTML = c.listaNegra
    ? '<p style="margin:0 0 8px"><span class="tag t-negra"><i></i>Lista negra</span>' + (c.motivoNegra ? " " + esc(c.motivoNegra) : "") + '</p><p class="muted" style="margin:0 0 8px;font-size:.85rem">No se le pueden abrir créditos nuevos.' + (c.negraPorName ? " La mandó " + esc(c.negraPorName) + "." : "") + '</p><button type="button" class="btn ghost" data-m="unblack">Quitar de la lista negra</button>'
    : '<p class="muted" style="margin:0 0 4px">Si ya no le vas a dar más crédito, mándalo a la lista negra.</p><label for="xm">Motivo (opcional)</label><input id="xm" maxlength="140" placeholder="Ej. No pagó el último crédito"><p style="margin:10px 0 0"><button type="button" class="btn danger" data-m="black">Mandar a lista negra</button></p>';
}

function openClient(id) {
  const c = clients.find((x) => x.id === id); if (!c) return;
  if (fotosUnsub) fotosUnsub();
  editId = id; fotos = [];
  modalEl.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="mt">' +
    '<div class="mh"><h3 id="mt">Datos del cliente</h3><button type="button" class="ic" data-m="close" aria-label="Cerrar">✕</button></div>' +
    '<div class="pr">' + cavHtml(c, true) + '<div><label class="btn ghost fl" for="xf">Cambiar foto de perfil</label><input id="xf" type="file" accept="image/*" hidden></div></div>' +
    '<form id="xform"><label for="xn">Nombre completo</label><input id="xn" required maxlength="60" value="' + esc(c.name) + '">' +
    '<div class="row"><div><label for="xp">Teléfono</label><input id="xp" type="tel" maxlength="20" value="' + esc(c.phone) + '"></div><div><label for="xb">Barrio</label><input id="xb" maxlength="40" value="' + esc(c.barrio) + '"></div></div>' +
    '<label for="xa">Dirección</label><input id="xa" maxlength="100" value="' + esc(c.address) + '"><label for="xno">Nota (opcional)</label><input id="xno" maxlength="140" value="' + esc(c.note) + '">' +
    '<p class="err" id="xerr" role="alert"></p><div class="acts" style="margin-top:8px"><button class="btn">Guardar cambios</button><button type="button" class="btn ghost" data-m="close">Cerrar</button></div>' +
    '<p class="muted" style="margin:8px 0 0;font-size:.85rem">' + esc(who(c)) + "</p></form>" +
    '<h3 style="margin-top:22px;font-size:1.05rem">Lista negra</h3><div id="xneg"></div>' +
    '<h3 style="margin-top:22px;font-size:1.05rem">Fotos</h3><p class="muted" style="margin:4px 0 10px">Casa, negocio, documento… (máximo 10)</p><div class="gal" id="gal"></div>' +
    '<label class="btn ghost fl" for="xg" style="margin-top:12px">Agregar fotos</label><input id="xg" type="file" accept="image/*" multiple hidden>' +
    '<p class="muted" id="gmsg" role="status" style="margin:8px 0 0"></p><p class="err" id="gerr" role="alert"></p>' +
    '<h3 style="margin-top:22px;font-size:1.05rem">Créditos</h3><div id="xcred"></div></div>';
  modalEl.hidden = false; document.body.classList.add("lock");
  paintFotos(); paintXcred(); paintXneg();
  fotosUnsub = onSnapshot(fotosCol(id), (s) => {
    fotos = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    paintFotos();
  }, () => { const e = $("gerr"); if (e) e.textContent = "No se pudieron cargar las fotos."; });
}

/* ---------- perfil del cliente: datos, créditos activos y saldados, historial de atrasos ---------- */
let perfilId = null;
function openPerfil(id) {
  if (!clients.some((x) => x.id === id)) return;
  perfilId = id;
  modalEl.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="mt"><div id="perfilBox"></div></div>';
  modalEl.hidden = false; document.body.classList.add("lock");
  paintPerfil();
}

function paintPerfil() {
  const box = $("perfilBox"), c = clients.find((x) => x.id === perfilId); if (!box || !c) return;
  const today = ds(new Date()), info = categoria(c, today), mine = credits.filter((x) => x.clienteId === c.id);
  const done = (k) => k.liquidado || (k.pagos || []).length >= k.cuotas;
  const act = mine.filter((k) => !done(k)), fin = mine.filter(done);
  const atrasos = [];
  mine.forEach((k) => {
    const pagos = k.pagos || [], en = k.pagosEn || {};
    schedule(k).forEach((f) => {
      if (pagos.includes(f)) {
        const r = en["d" + f.replace(/-/g, "")], dias = r && r.t ? dayNum(ds(new Date(r.t))) - dayNum(f) : 0;
        if (dias > GRACIA) atrasos.push({ f, dias, pago: ds(new Date(r.t)), k, abierto: false });
      } else if (f < today && !k.liquidado) atrasos.push({ f, dias: dayNum(today) - dayNum(f), k, abierto: true });
    });
    if (k.freq === "unico" && k.liquidado && k.liquidado.fecha) { const dias = dayNum(k.liquidado.fecha) - dayNum(k.inicio); if (dias > GRACIA) atrasos.push({ f: k.inicio, dias, pago: k.liquidado.fecha, k, abierto: false }); }
  });
  atrasos.sort((a, b) => b.f.localeCompare(a.f));
  const fila = (k, terminado) => {
    const v = credStats(k, today).vencidas, prox = schedule(k).find((f) => !(k.pagos || []).includes(f) && f >= today);
    return '<div class="ev"><div class="b"><b>Préstamo ' + money(k.monto) + "</b><small>" +
      (terminado ? (k.liquidado ? "Liquidó el " + fmtKey(k.liquidado.fecha) + (k.freq === "unico" ? "" : " pagando antes") : "Pagó las " + k.cuotas + " cuotas") : (k.pagos || []).length + " de " + k.cuotas + " cuotas cobradas") +
      ", " + planTxt(k) + ". Total " + money(totalCredito(k) - (k.liquidado ? +k.liquidado.descuento || 0 : 0)) + "</small>" +
      (!terminado && prox ? "<small>Próxima cuota: " + fmtKey(prox) + " · " + money(valorCuotaDe(k, prox)) + "</small>" : "") +
      (v.length ? '<small style="color:var(--danger)">Debe ' + plural(v.length, "cuota", "cuotas") + " desde " + fmtKey(v[0]) + "</small>" : "") + "</div>" +
      '<button type="button" class="ic" data-rec="' + k.id + '">Saldo</button>' + (v.length ? '<button type="button" class="ic" data-late="' + k.id + '">Cobrar atrasada</button>' : "") + "</div>";
  };
  const place = [c.address, c.barrio].filter(Boolean).join(", "), wa = c.phone ? waUrl(c.phone, "Hola " + c.name + ", te escribimos de Servi Crédito. ¿Cómo estás?") : "";
  const tarde = atrasos.filter((a) => !a.abierto).length, abiertas = atrasos.filter((a) => a.abierto).length;
  const h3 = '<h3 style="margin-top:22px;font-size:1.05rem">';
  box.innerHTML = '<div class="mh"><h3 id="mt">Perfil del cliente</h3><button type="button" class="ic" data-m="close" aria-label="Cerrar">✕</button></div>' +
    '<div class="ev" style="border:0">' + cavHtml(c, false) + '<div class="b"><b>' + esc(c.name) + "</b>" + tagHtml(c, info) + (place ? "<small>" + esc(place) + "</small>" : "") +
    (c.phone ? '<small><a href="tel:' + esc(c.phone) + '">' + esc(c.phone) + "</a>" + (wa ? ' · <a href="' + esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : "") + "</small>" : "") +
    (c.note ? "<small>" + esc(c.note) + "</small>" : "") + "<small>" + esc(who(c)) + "</small></div></div>" +
    '<div class="acts" style="margin-top:8px"><button type="button" class="btn ghost" data-m="editar">Editar datos y fotos</button></div>' +
    h3 + "Créditos activos (" + act.length + ")</h3>" + (act.length ? act.map((k) => fila(k, false)).join("") : '<p class="muted" style="margin:0">No tiene créditos activos.</p>') +
    h3 + "Ya saldados (" + fin.length + ")</h3>" + (fin.length ? fin.map((k) => fila(k, true)).join("") : '<p class="muted" style="margin:0">Todavía no ha saldado ninguno.</p>') +
    h3 + "Historial de atrasos</h3>" +
    '<p class="muted" style="margin:4px 0 8px">' + (atrasos.length ? "Pagó tarde " + plural(tarde, "cuota", "cuotas") + (abiertas ? " y tiene " + plural(abiertas, "cuota", "cuotas") + " sin pagar." : ".") : "Nunca se ha atrasado en una cuota.") + "</p>" +
    atrasos.slice(0, 30).map((a) => '<div class="ev"><div class="b"><b>Cuota del ' + fmtKey(a.f) + "</b><small>Préstamo " + money(a.k.monto) + " · " +
      (a.abierto ? '<span style="color:var(--danger)">sin pagar, lleva ' + plural(a.dias, "día", "días") + " de atraso</span>" : "pagó el " + fmtKey(a.pago) + ", " + plural(a.dias, "día", "días") + " tarde") + "</small></div></div>").join("") +
    (atrasos.length > 30 ? '<p class="muted">… y ' + (atrasos.length - 30) + " más.</p>" : "") +
    '<p class="muted" style="font-size:.8rem;margin:10px 0 0">Cuenta como atraso pagar más de ' + plural(GRACIA, "día", "días") + " después de la fecha de la cuota.</p>";
}

function closeClient() {
  if (fotosUnsub) fotosUnsub();
  fotosUnsub = null; editId = null; perfilId = null; fotos = [];
  modalEl.innerHTML = ""; modalEl.hidden = true;
  if (!reciboSt) document.body.classList.remove("lock");
}

function showLb(src, host = modalEl) {
  const d = document.createElement("div"); d.className = "lb";
  d.innerHTML = '<img alt="Foto ampliada">';
  d.querySelector("img").src = src;
  d.onclick = () => d.remove();
  host.appendChild(d);
}

async function deleteClient(id) {
  if (credits.some((x) => x.clienteId === id)) { note("Este cliente tiene créditos, así que no se puede eliminar."); return; }
  if (!confirm("¿Eliminar este cliente y sus fotos?")) return;
  try {
    const s = await getDocs(fotosCol(id)), b = writeBatch(db);
    s.forEach((d) => b.delete(d.ref));
    b.delete(cliDoc(id));
    await b.commit();
  } catch (e) { note("No se pudo eliminar el cliente."); }
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (reciboSt) { closeRecibo(); return; }
  if (editId) { const lb = modalEl.querySelector(".lb"); if (lb) lb.remove(); else closeClient(); }
});

reciboEl.addEventListener("click", (ev) => {
  if (ev.target === reciboEl) { closeRecibo(); return; }
  const b = ev.target.closest("button"); if (!b) return;
  if (b.dataset.r === "close") closeRecibo();
  else if (b.dataset.r === "share") compartirRecibo();
  else if (b.dataset.r === "liq") liquidar(reciboSt.id);
  else if (b.dataset.r === "fu") fijarFecha(reciboSt.id);
});

modalEl.addEventListener("click", (ev) => {
  if (ev.target === modalEl) { closeClient(); return; }
  const b = ev.target.closest("button"); if (!b) return;
  const d = b.dataset;
  const gerr = (m) => { const e = $("gerr"); if (e) e.textContent = m; };
  if (d.m === "close") closeClient();
  else if (d.m === "editar") { const id = perfilId; closeClient(); if (id) openClient(id); }
  else if (d.m === "black") {
    const c = clients.find((x) => x.id === editId); if (!c) return;
    if (!confirm("¿Mandar a " + c.name + " a la lista negra? No se le podrán abrir más créditos.")) return;
    updateDoc(cliDoc(c.id), { listaNegra: true, motivoNegra: $("xm").value.trim(), negraEn: Date.now(), negraPorName: myName(), ...stamp() }).catch(() => gerr("No se pudo guardar. Inténtalo de nuevo."));
  }
  else if (d.m === "unblack") {
    const c = clients.find((x) => x.id === editId); if (!c) return;
    updateDoc(cliDoc(c.id), { listaNegra: false, motivoNegra: "", ...stamp() }).catch(() => gerr("No se pudo guardar. Inténtalo de nuevo."));
  }
  else if (d.late) cobrarAtrasada(d.late);
  else if (d.rec) showRecibo(d.rec);
  else if (d.krm) {
    if (confirm("¿Eliminar este crédito y su historial de cobros?")) deleteDoc(credDoc(d.krm)).catch(() => gerr("No se pudo eliminar el crédito."));
  }
  else if (d.ph) { const p = fotos.find((x) => x.id === d.ph); if (p) showLb(p.data); }
  else if (d.phrm) {
    if (confirm("¿Eliminar esta foto?")) deleteDoc(doc(db, "clientes", editId, "fotos", d.phrm)).catch(() => { const e = $("gerr"); if (e) e.textContent = "No se pudo eliminar la foto."; });
  }
});

modalEl.addEventListener("change", async (ev) => {
  const t = ev.target, id = editId;
  if (!id || !t.files || !t.files.length) return;
  const files = Array.from(t.files); t.value = "";
  const ok = (m) => { if (editId === id && $("gmsg")) $("gmsg").textContent = m; };
  const bad = (m) => { if (editId === id && $("gerr")) $("gerr").textContent = m; };
  bad("");
  try {
    if (t.id === "xf") {
      ok("Guardando foto de perfil…");
      const data = await shrink(files[0], 200, 0.75);
      await updateDoc(cliDoc(id), { foto: data, ...stamp() });
      ok("Foto de perfil actualizada.");
    } else if (t.id === "xg") {
      const room = 10 - fotos.length;
      if (room <= 0) { bad("Ya hay 10 fotos. Elimina alguna para agregar otra."); return; }
      const list = files.slice(0, room);
      for (let i = 0; i < list.length; i++) {
        ok("Subiendo foto " + (i + 1) + " de " + list.length + "…");
        const data = await shrink(list[i], 900, 0.7);
        await addDoc(fotosCol(id), { data, createdAt: Date.now(), por: user.uid, porName: myName() });
      }
      await updateDoc(cliDoc(id), stamp());
      ok(files.length > list.length ? "Se subieron " + list.length + " fotos (el máximo es 10)." : "Listo.");
    }
  } catch (e) { ok(""); bad("No se pudo subir la foto. Inténtalo de nuevo."); }
});

/* ---------- datos en tiempo real ---------- */
function snapErr() {
  if (errShown) return;
  errShown = true;
  note("No se pudieron cargar los datos. Revisa tu conexión y las reglas de Firestore.");
}

function listen() {
  unsubs = [
    onSnapshot(evCol(), (snap) => { events = snap.docs.map((d) => ({ id: d.id, ...d.data() })); paintCal(); paintDay(); check(); }, snapErr),
    onSnapshot(cliCol(), (snap) => {
      clients = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      paintClients(); paintSolicitudes();
      if (editId) { if (clients.some((c) => c.id === editId)) { paintMav(); paintXneg(); } else closeClient(); }
    }, snapErr),
    onSnapshot(credCol(), (snap) => { credits = snap.docs.map((d) => ({ id: d.id, ...d.data() })); paintCal(); paintDay(); paintCredits(); paintClientList(); paintXcred(); if (perfilId) paintPerfil(); if (reciboSt) paintRecibo(); }, snapErr),
    onSnapshot(collection(db, "catalogo"), (s) => { secciones = s.docs.map((d) => ({ id: d.id, ...d.data() })); catErr = ""; paintCatalog(); }, catFail),
    onSnapshot(collection(db, "productos"), (s) => { productos = s.docs.map((d) => ({ id: d.id, ...d.data() })); paintCatalog(); }, catFail),
    onSnapshot(collection(db, "solicitudes"), (s) => { solicitudes = s.docs.map((d) => ({ id: d.id, ...d.data() })); solErr = ""; paintSolicitudes(); },
      () => { solErr = "No se pudieron cargar las solicitudes. Revisa las reglas de Firestore (los cobradores deben poder leer y actualizar /solicitudes)."; paintSolicitudes(); })
  ];
}

// Pasa los clientes y créditos que antes eran privados (users/{uid}/clientes y /creditos) a la lista compartida.
async function migrar() {
  if (!profile || profile.migrado) return;
  try {
    const sc = await getDocs(collection(db, "users", user.uid, "clientes")), sk = await getDocs(collection(db, "users", user.uid, "creditos"));
    const ops = [];
    sc.forEach((d) => ops.push(["clientes", d]));
    sk.forEach((d) => ops.push(["creditos", d]));
    for (let i = 0; i < ops.length; i += 200) {
      const b = writeBatch(db);
      ops.slice(i, i + 200).forEach(([col, d]) => {
        b.set(doc(db, col, d.id), { ...d.data(), creadoPor: user.uid, creadoPorName: myName() });
        b.delete(d.ref);
      });
      await b.commit();
    }
    await updateDoc(doc(db, "users", user.uid), { migrado: true });
    profile.migrado = true;
  } catch (e) { console.error("No se pudo migrar:", e); }
}

/* ---------- sesión ---------- */
onAuthStateChanged(auth, async (u) => {
  user = u;
  unsubs.forEach((f) => f()); unsubs = [];
  closeClient(); closeRecibo();
  events = []; clients = []; credits = []; secciones = []; productos = []; secSel = ""; catErr = ""; solicitudes = []; solErr = ""; profile = null; errShown = false; alertsEl.innerHTML = "";
  if (!u) { loginView(); return; }
  try {
    const s = await getDoc(doc(db, "users", u.uid));
    if (!s.exists()) {
      app.innerHTML = profileForm({ name: u.displayName || "", phone: "", city: "", bio: "" }, true);
      return;
    }
    profile = s.data();
    await migrar();
    listen();
    shell();
  } catch (e) {
    err = "No pudimos cargar tu perfil. Revisa tu conexión y las reglas de Firestore.";
    loginView();
  }
});

async function googleLogin() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") { await signInWithRedirect(auth, provider); return; }
    if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") return;
    err = e.code === "auth/unauthorized-domain" ? "Este dominio no está autorizado en Firebase Authentication." : "No se pudo iniciar sesión con Google. Inténtalo de nuevo.";
    loginView();
  }
}

/* ---------- recordatorios ---------- */
function note(msg, href, label) {
  const d = document.createElement("div"); d.className = "alert";
  d.innerHTML = "<span>" + esc(msg) + "</span>" + (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener" style="background:#14232B;color:#fff;border-radius:8px;padding:4px 10px;text-decoration:none">' + esc(label || "WhatsApp") + "</a>" : "") + "<button>Cerrar</button>";
  d.querySelector("button").onclick = () => d.remove();
  alertsEl.appendChild(d);
}
function check() {
  if (!user) return;
  const t = Date.now();
  events.forEach((e) => {
    if (e.done || e.notified || e.remind === null || e.remind === undefined) return;
    const at = new Date(e.date + "T" + e.time).getTime();
    if (t >= at - e.remind * 60000 && t < at + 6 * 3600000) {
      e.notified = true;
      updateDoc(doc(db, "users", user.uid, "events", e.id), { notified: true }).catch(() => {});
      const m = "Recordatorio: " + e.title + " (" + e.date.split("-").reverse().join("/") + " a las " + e.time + ")";
      note(m);
      try { if ("Notification" in window && Notification.permission === "granted") new Notification("Mi Agenda", { body: m }); } catch (x) {}
    }
  });
}
setInterval(check, 20000);

/* ---------- eventos de la interfaz ---------- */
// Borra solo lo privado (perfil y agenda). Los clientes y créditos son de todos y se conservan.
// Primero confirma la identidad: así, si Google la pide, no se pierde nada a medias.
async function deleteAccount() {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await reauthenticateWithPopup(auth.currentUser, provider);
    const snap = await getDocs(evCol()), refs = [];
    snap.forEach((d) => refs.push(d.ref));
    refs.push(doc(db, "users", user.uid));
    unsubs.forEach((f) => f()); unsubs = [];
    for (let i = 0; i < refs.length; i += 400) {
      const b = writeBatch(db);
      refs.slice(i, i + 400).forEach((r) => b.delete(r));
      await b.commit();
    }
    await deleteUser(auth.currentUser);
  } catch (e) {
    confirmDel = false;
    if (profile) {
      if (!unsubs.length) listen();
      shell();
      note(e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request" ? "No se eliminó la cuenta." : "No se pudo eliminar la cuenta. Inténtalo de nuevo.");
    }
  }
}

app.addEventListener("click", async (ev) => {
  const fila = ev.target.closest("[data-cperfil]");
  if (fila && !ev.target.closest("a, button, input, select, label")) { openPerfil(fila.dataset.cperfil); return; }
  const b = ev.target.closest("button"); if (!b) return;
  const d = b.dataset;
  if (d.act === "google") googleLogin();
  else if (d.act === "out") signOut(auth);
  else if (d.act === "del") { confirmDel = true; shell(); }
  else if (d.act === "del-no") { confirmDel = false; shell(); }
  else if (d.act === "del-yes") deleteAccount();
  else if (d.tab) { tab = d.tab; confirmDel = false; shell(); }
  else if (d.nav !== undefined) {
    if (+d.nav === 0) { const n = new Date(); view = { y: n.getFullYear(), m: n.getMonth() }; sel = ds(n); paintDay(); }
    else { const nd = new Date(view.y, view.m + +d.nav, 1); view = { y: nd.getFullYear(), m: nd.getMonth() }; }
    paintCal();
  }
  else if (d.day) { sel = d.day; paintCal(); paintDay(); }
  else if (d.done) { const e = events.find((x) => x.id === d.done); if (e) updateDoc(doc(db, "users", user.uid, "events", e.id), { done: !e.done }); }
  else if (d.rm) deleteDoc(doc(db, "users", user.uid, "events", d.rm));
  else if (d.solok) aprobarSolicitud(d.solok);
  else if (d.solno) rechazarSolicitud(d.solno);
  else if (d.sec || d.secren || d.secrm || d.pred || d.prrm || d.prph) catalogClick(d);
  else if (d.cperfil) openPerfil(d.cperfil);
  else if (d.cedit) openClient(d.cedit);
  else if (d.crm) deleteClient(d.crm);
  else if (d.f) { filtro = d.f; paintClientList(); }
  else if (d.late) cobrarAtrasada(d.late);
  else if (d.rec) showRecibo(d.rec);
  else if (d.pay) {
    const c = credits.find((x) => x.id === d.pay);
    if (c && c.freq === "unico") liquidar(c.id);
    else if (c) {
      const was = (c.pagos || []).includes(sel);
      markPaid(c, sel, !was);
      if (!was) showRecibo(c.id, sel);
    }
  }
});

async function handleForm(f) {
  if (f === "pf") {
    const data = { name: $("pn").value.trim(), phone: $("pp").value.trim(), city: $("pc").value.trim(), bio: $("pb").value.trim(), role: "cobrador" };
    try {
      await setDoc(doc(db, "users", user.uid), data, { merge: true });
      const first = !profile;
      profile = { ...(profile || {}), ...data };
      if (first) {
        listen();
        shell();
      } else { shell(); note("Perfil actualizado."); }
    } catch (e) { $("perr").textContent = "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo."; }
  } else if (f === "evForm") {
    const r = $("er").value;
    try {
      await addDoc(evCol(), { date: sel, time: $("eh").value, title: $("et").value.trim(), note: $("en").value.trim(), remind: r === "" ? null : +r, done: false, notified: false });
      if (r !== "") { try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch (x) {} }
      $("et").value = ""; $("en").value = "";
    } catch (e) { note("No se pudo guardar el evento. Inténtalo de nuevo."); }
  } else if (f === "cliForm") {
    try {
      await addDoc(cliCol(), { name: $("cn").value.trim(), phone: $("cp").value.trim(), barrio: $("cb").value.trim(), address: $("ca").value.trim(), note: $("cno").value.trim(), createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
      ["cn", "cp", "cb", "ca", "cno"].forEach((i) => { $(i).value = ""; });
      note("Cliente guardado.");
    } catch (e) { note("No se pudo guardar el cliente. Inténtalo de nuevo."); }
  } else if (f === "credForm") {
    const sv = $("kc").value;
    try {
      const monto = montoForm(), freq = $("kf").value, inicio = $("ki").value, meses = Number($("kz").value) || 1, prenda = $("kpr").value, fu = $("kfu").value, pl = planPrestamo(monto, freq, true, meses);
      if (!pl) { $("kerr").textContent = "Elige o escribe el monto prestado (mínimo $10.000)."; return; }
      if (!prenda) { $("kerr").textContent = "Elige si el crédito es con prenda o sin prenda."; return; }
      if (fu && !fechaValida(freq, fu, ds(new Date()), meses)) { $("kerr").textContent = "La fecha de pago debe ser después de hoy y dentro del plazo."; return; }
      const u = fu ? creditoUnico(monto, freq, fu, ds(new Date()), meses) : null;
      let id = sv, name = "", tel = "";
      if (sv) {
        const cl = clients.find((c) => c.id === sv) || {};
        if (cl.listaNegra) { $("kerr").textContent = "Este cliente está en la lista negra. Quítalo de ahí (botón Editar) para abrirle un crédito."; return; }
        name = cl.name || ""; tel = cl.phone || "";
      } else {
        name = $("kn").value.trim();
        if (!name) { $("kerr").textContent = "Escribe el nombre del cliente nuevo."; return; }
        const r = await addDoc(cliCol(), { name, phone: $("kp").value.trim(), barrio: $("kb").value.trim(), address: "", note: "", createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
        id = r.id; tel = $("kp").value.trim();
      }
      await addDoc(credCol(), { clienteId: id, clienteName: name, monto, cuota: pl.cuota, cuotas: pl.cuotas, total: pl.total, freq, meses, prenda, inicio, ...u, pagos: [], createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
      ["km", "kmo", "kn", "kp", "kb", "kfu"].forEach((i) => { $(i).value = ""; });
      $("kerr").textContent = "";
      paintPlan();
      const msg = "Hola " + name + ", se abrió tu crédito de " + money(monto) + ". Con el " + (RECARGO * meses) + " % pagas en total " + money(pl.total) + ": " + pl.detalle + ", desde el " + inicio.split("-").reverse().join("/") + ". Cualquier duda, escríbenos al " + WA_NEGOCIO_TXT + ".";
      note("Crédito abierto para " + name + ".", waUrl(tel, u ? "Hola " + name + ", se abrió tu crédito de " + money(monto) + ". Pagas todo el " + fmtKey(fu) + ": " + money(u.total) + "." : msg), "Avisar por WhatsApp");
    } catch (e) { note("No se pudo abrir el crédito. Inténtalo de nuevo."); }
  } else if (f === "secForm") {
    try {
      const r = doc(collection(db, "catalogo"));
      secSel = r.id;
      await setDoc(r, { name: $("sn").value.trim(), createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
      if ($("sn")) $("sn").value = "";
    } catch (e) { note("No se pudo crear la sección. Inténtalo de nuevo."); }
  } else if (f === "prodForm") {
    const sec = secSel, file = $("pdi").files[0];
    if (!sec) return;
    try {
      const data = { seccionId: sec, name: $("pdn").value.trim(), precio: +$("pdp").value.replace(/\D/g, ""), precioDocena: +$("pdm").value.replace(/\D/g, "") || 0, referencia: $("pdr").value.trim(), tallas: $("pdt").value.trim(), createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() };
      data.foto = file ? await shrink(file, 600, 0.7) : "";
      await addDoc(collection(db, "productos"), data);
      if ($("prodForm")) $("prodForm").reset();
      note("Producto guardado.");
    } catch (e) { note("No se pudo guardar el producto. Inténtalo de nuevo."); }
  } else if (f === "xform") {
    const id = editId; if (!id) return;
    const name = $("xn").value.trim();
    if (!name) { $("xerr").textContent = "Escribe el nombre del cliente."; return; }
    try {
      const b = writeBatch(db);
      b.update(cliDoc(id), { name, phone: $("xp").value.trim(), barrio: $("xb").value.trim(), address: $("xa").value.trim(), note: $("xno").value.trim(), ...stamp() });
      credits.filter((c) => c.clienteId === id && c.clienteName !== name).forEach((c) => b.update(credDoc(c.id), { clienteName: name }));
      await b.commit();
      closeClient();
      note("Cliente actualizado.");
    } catch (e) { const x = $("xerr"); if (x) x.textContent = "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo."; }
  }
}

// Desactiva el botón mientras guarda, para que un doble toque no duplique registros.
async function onSubmit(ev) {
  ev.preventDefault();
  const btn = ev.submitter;
  if (btn) btn.disabled = true;
  try { await handleForm(ev.target.id); } finally { if (btn) btn.disabled = false; }
}
app.addEventListener("submit", onSubmit);
modalEl.addEventListener("submit", onSubmit);

app.addEventListener("change", (ev) => { if (ev.target.id === "kc") paintCredSelect(); else if (ev.target.id === "kf" || ev.target.id === "km" || ev.target.id === "kz" || ev.target.id === "kfu") paintPlan(); });
app.addEventListener("input", (ev) => { if (ev.target.id === "kmo") paintPlan(); });

app.addEventListener("input", (ev) => {
  if (ev.target.id === "cq") { q = ev.target.value; paintClients(); }
});
