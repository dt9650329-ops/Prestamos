import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, reauthenticateWithPopup, onAuthStateChanged, signOut, deleteUser }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, addDoc, onSnapshot, getDocs, writeBatch, arrayUnion, arrayRemove }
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

let user = null, profile = null, events = [], clients = [], credits = [], unsubs = [], tab = "clientes", confirmDel = false, err = "", q = "";
let editId = null, fotos = [], fotosUnsub = null, errShown = false;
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
    '<div class="tabs" role="tablist"><button role="tab" data-tab="clientes" aria-selected="' + (tab === "clientes") + '">Clientes</button><button role="tab" data-tab="agenda" aria-selected="' + (tab === "agenda") + '">Agenda</button><button role="tab" data-tab="perfil" aria-selected="' + (tab === "perfil") + '">Perfil</button></div>';
  if (tab === "clientes") {
    h += clientsView();
  } else if (tab === "agenda") {
    h += '<div class="main"><div class="card" id="cal"></div><div class="card"><h3 id="dayTitle" style="text-transform:capitalize"></h3><div id="evList"></div>' +
      '<form id="evForm" style="margin-top:12px;border-top:1px solid var(--line);padding-top:4px"><label for="et">Nuevo evento</label><input id="et" required maxlength="80" placeholder="Ej. Reunión con cliente">' +
      '<div class="row"><div><label for="eh">Hora</label><input id="eh" type="time" required value="09:00"></div><div><label for="er">Recordatorio</label><select id="er"><option value="">Sin recordatorio</option><option value="0">A la hora</option><option value="10">10 min antes</option><option value="30">30 min antes</option><option value="60">1 hora antes</option><option value="1440">1 día antes</option></select></div></div>' +
      '<label for="en">Nota (opcional)</label><input id="en" maxlength="140"><p style="margin:12px 0 0"><button class="btn">Guardar evento</button></p></form></div></div>';
  } else h += profileForm(u, false);
  app.innerHTML = h;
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
  list.innerHTML = dueHtml() + h;
}

const STEP = { diario: 1, semanal: 7, quincenal: 15 };
const money = (n) => "$" + Number(n || 0).toLocaleString("es-CO");
function dayNum(k) { const p = k.split("-"); return Math.round(new Date(+p[0], +p[1] - 1, +p[2]).getTime() / 86400000); }
function isDue(c, k) {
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
function dueHtml() {
  const due = dueOn(sel);
  if (!due.length) return "";
  let h = '<h3 style="font-size:1.05rem;margin:4px 0 0">A cobrar (' + due.length + ")</h3>";
  due.forEach((c) => {
    const paid = (c.pagos || []).includes(sel);
    h += '<div class="ev' + (paid ? " done" : "") + '"><div class="b"><b>' + esc(c.clienteName) + "</b><small>Cuota " + money(c.cuota) + ", paga " + esc(c.freq) + "</small></div>" +
      '<button class="ic" data-pay="' + c.id + '">' + (paid ? "Reabrir" : "Cobrado") + "</button></div>";
  });
  return h;
}

function creditForm() {
  return '<div class="card"><h3>Abrir crédito</h3><form id="credForm"><label for="kc">Cliente</label><select id="kc"></select>' +
    '<div id="newCli"><label for="kn">Nombre del cliente nuevo</label><input id="kn" maxlength="60"><div class="row"><div><label for="kp">Teléfono</label><input id="kp" type="tel" maxlength="20"></div><div><label for="kb">Barrio</label><input id="kb" maxlength="40"></div></div></div>' +
    '<div class="row"><div><label for="km">Monto prestado</label><input id="km" type="number" min="1" step="any" inputmode="numeric" required></div><div><label for="kq">Valor de la cuota</label><input id="kq" type="number" min="1" step="any" inputmode="numeric" required></div></div>' +
    '<div class="row"><div><label for="kt">Número de cuotas</label><input id="kt" type="number" min="1" step="1" inputmode="numeric" required></div><div><label for="kf">¿Cómo paga?</label><select id="kf"><option value="diario">Diario</option><option value="semanal">Semanal</option><option value="quincenal">Quincenal</option></select></div></div>' +
    '<label for="ki">Primer cobro</label><input id="ki" type="date" required value="' + ds(new Date()) + '">' +
    '<p class="err" id="kerr"></p><p style="margin:12px 0 0"><button class="btn">Abrir crédito</button></p></form></div>';
}

function paintCredits() {
  const el = $("credList"); if (!el) return;
  const done = (c) => (c.pagos || []).length >= c.cuotas;
  const act = credits.filter((c) => !done(c)), paid = credits.filter(done);
  const row = (c, fin) => '<div class="ev"><div class="b"><b>' + esc(c.clienteName) + "</b><small>" + (fin ? "Pagó las " + c.cuotas + " cuotas" : (c.pagos || []).length + " de " + c.cuotas + " cuotas cobradas") + ", " + money(c.cuota) + " " + esc(c.freq) + "</small>" +
    (c.creadoPorName ? "<small>Abrió " + esc(c.creadoPorName) + "</small>" : "") + "</div></div>";
  el.innerHTML = '<p class="muted" style="margin:0 0 4px">Activos (' + act.length + ")</p>" + (act.length ? act.map((c) => row(c, false)).join("") : '<p class="muted">No hay créditos activos.</p>') +
    '<p class="muted" style="margin:16px 0 4px">Ya pagaron (' + paid.length + ")</p>" + (paid.length ? paid.map((c) => row(c, true)).join("") : '<p class="muted">Aún nadie ha terminado de pagar.</p>');
}

function paintCredSelect() {
  const sl = $("kc"); if (!sl) return;
  const cur = sl.value;
  sl.innerHTML = '<option value="">Cliente nuevo</option>' + clients.slice().sort((a, b) => a.name.localeCompare(b.name, "es")).map((c) => '<option value="' + c.id + '">' + esc(c.name) + "</option>").join("");
  if (cur && clients.some((c) => c.id === cur)) sl.value = cur;
  $("newCli").style.display = sl.value ? "none" : "";
}

function clientsView() {
  return '<div class="main"><div style="display:grid;gap:16px;align-content:start"><div class="card"><h3>Clientes</h3><label for="cq">Buscar</label><input id="cq" placeholder="Nombre o teléfono" value="' + esc(q) + '"><div id="cliList" style="margin-top:8px"></div></div><div class="card"><h3>Créditos</h3><div id="credList"></div></div></div>' +
    '<div style="display:grid;gap:16px"><div class="card"><h3>Nuevo cliente</h3><form id="cliForm"><label for="cn">Nombre completo</label><input id="cn" required maxlength="60">' +
    '<div class="row"><div><label for="cp">Teléfono</label><input id="cp" type="tel" maxlength="20"></div><div><label for="cb">Barrio</label><input id="cb" maxlength="40"></div></div>' +
    '<label for="ca">Dirección</label><input id="ca" maxlength="100"><label for="cno">Nota (opcional)</label><input id="cno" maxlength="140">' +
    '<p style="margin:12px 0 0"><button class="btn">Guardar cliente</button></p></form></div>' + creditForm() + "</div></div>";
}

function cavHtml(c, big) {
  return '<div class="cav' + (big ? " big" : "") + '"' + (big ? ' id="mav"' : ' aria-hidden="true"') + ">" + (c.foto ? '<img src="' + esc(c.foto) + '" alt="">' : esc(ini(c.name))) + "</div>";
}

function paintClients() {
  const list = $("cliList"); if (!list) return;
  const s = q.trim().toLowerCase();
  const rows = clients.filter((c) => !s || (c.name + " " + (c.phone || "")).toLowerCase().includes(s)).sort((a, b) => a.name.localeCompare(b.name, "es"));
  let h = rows.length ? "" : '<p class="muted">' + (clients.length ? "Ningún cliente coincide con tu búsqueda." : "Aún no tienes clientes. Agrega el primero.") + "</p>";
  rows.forEach((c) => {
    const place = [c.address, c.barrio].filter(Boolean).join(", "), meta = who(c);
    h += '<div class="ev">' + cavHtml(c, false) + '<div class="b"><b>' + esc(c.name) + "</b>" + (place ? "<small>" + esc(place) + "</small>" : "") +
      (c.phone ? '<small><a href="tel:' + esc(c.phone) + '">' + esc(c.phone) + "</a></small>" : "") + (c.note ? "<small>" + esc(c.note) + "</small>" : "") +
      (meta ? "<small>" + esc(meta) + "</small>" : "") + "</div>" +
      '<button class="ic" data-cedit="' + c.id + '">Editar</button>' +
      (c.creadoPor === user.uid ? '<button class="ic" data-crm="' + c.id + '" aria-label="Eliminar cliente">✕</button>' : "") + "</div>";
  });
  list.innerHTML = h;
  paintCredSelect(); paintCredits();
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
  const mine = credits.filter((c) => c.clienteId === editId);
  el.innerHTML = mine.length ? mine.map((c) => {
    const n = (c.pagos || []).length;
    return '<div class="ev"><div class="b"><b>Préstamo ' + money(c.monto) + "</b><small>" + (n >= c.cuotas ? "Pagó las " + c.cuotas + " cuotas" : n + " de " + c.cuotas + " cuotas cobradas") + ", " + money(c.cuota) + " " + esc(c.freq) + "</small></div></div>";
  }).join("") : '<p class="muted" style="margin:0">Todavía no tiene créditos.</p>';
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
    '<h3 style="margin-top:22px;font-size:1.05rem">Fotos</h3><p class="muted" style="margin:4px 0 10px">Casa, negocio, documento… (máximo 10)</p><div class="gal" id="gal"></div>' +
    '<label class="btn ghost fl" for="xg" style="margin-top:12px">Agregar fotos</label><input id="xg" type="file" accept="image/*" multiple hidden>' +
    '<p class="muted" id="gmsg" role="status" style="margin:8px 0 0"></p><p class="err" id="gerr" role="alert"></p>' +
    '<h3 style="margin-top:22px;font-size:1.05rem">Créditos</h3><div id="xcred"></div></div>';
  modalEl.hidden = false; document.body.classList.add("lock");
  paintFotos(); paintXcred();
  fotosUnsub = onSnapshot(fotosCol(id), (s) => {
    fotos = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    paintFotos();
  }, () => { const e = $("gerr"); if (e) e.textContent = "No se pudieron cargar las fotos."; });
}

function closeClient() {
  if (fotosUnsub) fotosUnsub();
  fotosUnsub = null; editId = null; fotos = [];
  modalEl.innerHTML = ""; modalEl.hidden = true;
  document.body.classList.remove("lock");
}

function showLb(src) {
  const d = document.createElement("div"); d.className = "lb";
  d.innerHTML = '<img alt="Foto ampliada">';
  d.querySelector("img").src = src;
  d.onclick = () => d.remove();
  modalEl.appendChild(d);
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

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && editId) { const lb = modalEl.querySelector(".lb"); if (lb) lb.remove(); else closeClient(); } });

modalEl.addEventListener("click", (ev) => {
  if (ev.target === modalEl) { closeClient(); return; }
  const b = ev.target.closest("button"); if (!b) return;
  const d = b.dataset;
  if (d.m === "close") closeClient();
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
      paintClients();
      if (editId) { if (clients.some((c) => c.id === editId)) paintMav(); else closeClient(); }
    }, snapErr),
    onSnapshot(credCol(), (snap) => { credits = snap.docs.map((d) => ({ id: d.id, ...d.data() })); paintCal(); paintDay(); paintCredits(); paintXcred(); }, snapErr)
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
  closeClient();
  events = []; clients = []; credits = []; profile = null; errShown = false; alertsEl.innerHTML = "";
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
function note(msg) {
  const d = document.createElement("div"); d.className = "alert";
  d.innerHTML = "<span>" + esc(msg) + "</span><button>Cerrar</button>";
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
  else if (d.cedit) openClient(d.cedit);
  else if (d.crm) deleteClient(d.crm);
  else if (d.pay) {
    const c = credits.find((x) => x.id === d.pay);
    if (c) {
      const paid = (c.pagos || []).includes(sel);
      updateDoc(credDoc(c.id), { pagos: paid ? arrayRemove(sel) : arrayUnion(sel) }).catch(() => note("No se pudo registrar el cobro. Inténtalo de nuevo."));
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
      let id = sv, name = "";
      if (sv) name = (clients.find((c) => c.id === sv) || {}).name || "";
      else {
        name = $("kn").value.trim();
        if (!name) { $("kerr").textContent = "Escribe el nombre del cliente nuevo."; return; }
        const r = await addDoc(cliCol(), { name, phone: $("kp").value.trim(), barrio: $("kb").value.trim(), address: "", note: "", createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
        id = r.id;
      }
      await addDoc(credCol(), { clienteId: id, clienteName: name, monto: +$("km").value, cuota: +$("kq").value, cuotas: +$("kt").value, freq: $("kf").value, inicio: $("ki").value, pagos: [], createdAt: Date.now(), creadoPor: user.uid, creadoPorName: myName() });
      ["km", "kq", "kt", "kn", "kp", "kb"].forEach((i) => { $(i).value = ""; });
      $("kerr").textContent = "";
      note("Crédito abierto para " + name + ".");
    } catch (e) { note("No se pudo abrir el crédito. Inténtalo de nuevo."); }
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

app.addEventListener("change", (ev) => { if (ev.target.id === "kc") paintCredSelect(); });

app.addEventListener("input", (ev) => { if (ev.target.id === "cq") { q = ev.target.value; paintClients(); } });
