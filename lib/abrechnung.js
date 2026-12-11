import {validiereKasse,berechneKasse} from './kasse.js';
import {validiereKasse as alteKasse,berechneKasse as alteBerechnung} from './kasse-v50.js';
// Preise in Cent; Bezeichnungen und Preise werden niemals vom Browser übernommen.
export const ARTIKEL = [
  ['Bier/Radler/Alkoholfrei – 20er Kasten',1600],
  ['Bier/Radler/Alkoholfrei – 24er Kasten',2000],
  ['Bier/Radler/Alkoholfrei – Flasche',80],
  ['Cola – 24er Kasten',1800], ['Cola – Flasche',80],
  ['Hochwald Limo/Apfelschorle – 20er Kasten',2100],
  ['Hochwald Limo/Apfelschorle – Flasche 0,5 l',110],
  ['Hochwald Sprudel – 20er Kasten',1600],
  ['Hochwald Sprudel – Flasche 0,5 l',80],
  ['ISO Sport – 20er Kasten',1800], ['ISO Sport – Flasche',90],
  ['Sekt – Flasche',600], ['Hanuta/Duplo – Stück',40],
  ['Chips – Packung',100], ['Pfand – Flasche',25],
  ['Hugo / Aperol / Spritz – Dose',100]
];
export const ARTIKEL6=ARTIKEL.filter((_,i)=>i!==14);
// Datensatzversionen mit Zählzuständigkeit, signierter offener Vorlage und Katalog ohne Pfand.
export const NEUE_FORMATE=['6.0','6.1','6.4'];
// Seit 6.4: Belegnummer V + JJMMTT + laufende Nummer des Tages (vom Server vergeben).
export const BELEG_MUSTER=/^V\d{6}-[1-9]\d{0,2}$/;
export class PublicError extends Error {
  constructor(message, status = 400, code = '') { super(message); this.status = status; if (code) this.code = code; }
}
function text(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new PublicError('Ungültiger Text in der Abrechnung.');
  }
  const result = value.normalize('NFC').trim();
  if (required && !result) throw new PublicError('Bitte alle Pflichtfelder ausfüllen.');
  return result;
}
export function validieren(input) {
  const d = input?.abrechnung;
  const id = input?.id;
  const neu=NEUE_FORMATE.includes(d?.version);
  const ohneSpenden=['6.1','6.4'].includes(d?.version);
  const katalog=neu?ARTIKEL6:ARTIKEL;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      !d || typeof d !== 'object' || Array.isArray(d) ||
      typeof d.datum !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(d.datum) ||
      !Number.isFinite(Date.parse(d.datum)) || new Date(d.datum).toISOString().slice(0,10) !== d.datum ||
      !Array.isArray(d.waren) || !(neu?d.waren.length===15:[15,ARTIKEL.length].includes(d.waren.length)) ||
      !Array.isArray(d.ausgaben) || d.ausgaben.length > 50 ||
      typeof d.quittungen !== 'boolean') {
    throw new PublicError('Ungültige Abrechnung.');
  }
  const waren = katalog.slice(0, d.waren.length).map(([bezeichnung, preis], i) => {
    const anzahl = d.waren[i]?.anzahl;
    if (!Number.isInteger(anzahl) || anzahl < 0 || anzahl > 10000) {
      throw new PublicError('Ungültige Getränkemenge.');
    }
    return {bezeichnung, anzahl, einzelpreis: preis / 100, summe: anzahl * preis / 100};
  });
  let sonstigeCent = 0;
  const ausgaben = d.ausgaben.map(a => {
    if (!a || typeof a.betrag !== 'number' || !Number.isFinite(a.betrag) ||
        a.betrag < 0 || a.betrag > 100000 || Math.abs(a.betrag * 100 - Math.round(a.betrag * 100)) > 0.000001) {
      throw new PublicError('Ungültiger Ausgabenbetrag (höchstens zwei Nachkommastellen).');
    }
    const betrag = Math.round(a.betrag * 100);
    sonstigeCent += betrag;
    return {text: text(a.text, 200, betrag > 0), betrag: betrag / 100};
  });
  if (sonstigeCent > 0 && !d.quittungen) throw new PublicError('Bitte die Quittungen bestätigen.');
  const getraenkeCent = waren.reduce((sum, a, i) => sum + a.anzahl * katalog[i][1], 0);
  // Feste Reihenfolge, kein wechselnder Zeitstempel, keine ungeprüften Felder.
  const modern=d.version==='5.0';
  let teams,verantwortung,offen=false;
  if(neu){
    if(!Array.isArray(d.mannschaften)||d.mannschaften.length<1||d.mannschaften.length>2)throw new PublicError('Bitte eine oder zwei Mannschaften angeben.');
    teams=d.mannschaften.map(n=>text(n,55,true));
    if(teams.length===2 && teams[0].toLocaleLowerCase('de-DE')===teams[1].toLocaleLowerCase('de-DE'))throw new PublicError('Bitte unterschiedliche Mannschaften auswählen.');
    if(!['hallendienst','kassierer'].includes(d.kassenVerantwortung))throw new PublicError('Bitte auswählen, wer die Kasse zählt.');
    verantwortung=d.kassenVerantwortung;offen=verantwortung==='kassierer' && d.kasse?.modus==='ausstehend';
  }
  let kasse;
  if(modern){try{kasse=alteKasse(d.kasse);}catch(error){throw new PublicError(error.message);}}
  if(neu){try{
    if(ohneSpenden && ((d.kasse?.sonstigeEinnahmen??0)!==0 || (d.kasse?.einnahmenText??'')!==''))throw new PublicError('Sonstige Bareinnahmen sind in dieser Version nicht vorgesehen.');
    const rawKasse=ohneSpenden?{...d.kasse,sonstigeEinnahmen:0,einnahmenText:''}:d.kasse;
    kasse=validiereKasse(offen?{...rawKasse,modus:'betrag',bestand:0}:rawKasse);
    if(offen)kasse={modus:'ausstehend',sonstigeEinnahmen:kasse.sonstigeEinnahmen,einnahmenText:kasse.einnahmenText};
  }catch(error){throw new PublicError(error.message);}}
  let extra={};
  if(d.version==='6.4'){
    if(d.belegnummer!==undefined && d.belegnummer!==null){
      if(typeof d.belegnummer!=='string'||!BELEG_MUSTER.test(d.belegnummer))throw new PublicError('Ungültige Belegnummer.');
      extra.belegnummer=d.belegnummer;
    }
    if(d.korrekturen!==undefined && d.korrekturen!==null)extra.korrekturen=korrekturenPruefen(d.korrekturen);
    // Seit 6.7: Fassungsnummer, wenn dieselbe Abrechnung erneut mit anderen Daten gespeichert wurde (_2, _3 …).
    if(d.fassung!==undefined && d.fassung!==null){
      if(!Number.isInteger(d.fassung)||d.fassung<2||d.fassung>999)throw new PublicError('Ungültige Fassungsnummer.');
      extra.fassung=d.fassung;
    }
    // Seit 6.6: Nummer der verwendeten Kasse (Aufkleber 1–6). Optional, damit ältere 6.4-Vorgänge gültig bleiben.
    if(d.kasseNr!==undefined && d.kasseNr!==null){
      if(!Number.isInteger(d.kasseNr)||d.kasseNr<1||d.kasseNr>6)throw new PublicError('Bitte eine Kasse von 1 bis 6 auswählen.');
      extra.kasseNr=d.kasseNr;
    }
    // Seit 6.5: Verweis auf einen früheren Vorgang, der nach dem Senden bearbeitet und neu übermittelt wurde.
    if(d.ersetzt!==undefined && d.ersetzt!==null){
      const e=d.ersetzt;
      if(!e||typeof e!=='object'||typeof e.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(e.id)||e.id===id||
         (e.belegnummer!==undefined&&e.belegnummer!==''&&(typeof e.belegnummer!=='string'||!BELEG_MUSTER.test(e.belegnummer))))throw new PublicError('Ungültiger Verweis auf den ersetzten Vorgang.');
      extra.ersetzt={id:e.id,...(e.belegnummer?{belegnummer:e.belegnummer}:{})};
    }
  }
  return {
    version: ['4.2','4.3','4.4','4.5','5.0','6.0','6.1','6.4'].includes(d.version) ? d.version : '4.1', id, datum: d.datum,
    mannschaft: neu?teams.join(' / '):text(d.mannschaft, 120, true), person: text(d.person, 120, true),
    waren, ausgaben, quittungen: d.quittungen, bemerkung: text(d.bemerkung ?? '', 2000),
    summen: {getraenke: getraenkeCent / 100, sonstige: sonstigeCent / 100,
      gesamt: (getraenkeCent + sonstigeCent) / 100},
    ...(modern?{kasse,kassenabrechnung:alteBerechnung(Math.round(kasse.bestand*100),sonstigeCent,getraenkeCent,Math.round(kasse.sonstigeEinnahmen*100))}:{}),
    ...(neu?{mannschaften:teams,kassenVerantwortung:verantwortung,abschlussstatus:offen?'offen':'komplett',kasse,
      ...(!offen?{kassenabrechnung:berechneKasse(Math.round(kasse.bestand*100),sonstigeCent,getraenkeCent,Math.round(kasse.sonstigeEinnahmen*100),teams)}:{})}:{}),
    ...extra
  };
}
// Korrekturprotokoll (nur 6.4): wird vom Server erzeugt, beim erneuten Laden streng geprüft.
const DATUM=/^20\d{2}-\d{2}-\d{2}$/;
export function korrekturenPruefen(liste){
  if(!Array.isArray(liste)||liste.length>20)throw new PublicError('Ungültiges Korrekturprotokoll.');
  return liste.map((k,i)=>{
    if(!k||typeof k!=='object'||!Number.isInteger(k.stand)||k.stand<2||k.stand>999||(i>0&&k.stand<=liste[i-1]?.stand)||typeof k.datum!=='string'||!DATUM.test(k.datum)||
       !Array.isArray(k.aenderungen)||k.aenderungen.length<1||k.aenderungen.length>200||
       (k.vorherSignatur!==undefined&&(typeof k.vorherSignatur!=='string'||!/^[a-f0-9]{64}$/.test(k.vorherSignatur))))
      throw new PublicError('Ungültiges Korrekturprotokoll.');
    return {stand:k.stand,datum:k.datum,grund:text(k.grund,500,true),
      aenderungen:k.aenderungen.map(a=>({feld:text(a?.feld,120,true),alt:text(a?.alt,300),neu:text(a?.neu,300)})),
      ...(k.vorherSignatur?{vorherSignatur:k.vorherSignatur}:{})};
  });
}
// Für das Protokoll: lesbare Unterschiede zwischen zwei geprüften Abrechnungen.
export function aenderungen(alt,neu){
  const liste=[];const geld=n=>Number(n||0).toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2})+' €';
  const vergleich=(feld,a,b)=>{a=String(a??'');b=String(b??'');if(a!==b)liste.push({feld,alt:a.slice(0,300),neu:b.slice(0,300)});};
  vergleich('Datum',alt.datum,neu.datum);vergleich('Kasse',alt.kasseNr?'Kasse '+alt.kasseNr:'',neu.kasseNr?'Kasse '+neu.kasseNr:'');vergleich('Mannschaft',alt.mannschaft,neu.mannschaft);vergleich('Name',alt.person,neu.person);
  neu.waren.forEach((w,i)=>vergleich('Menge '+w.bezeichnung,alt.waren[i]?.anzahl??0,w.anzahl));
  const ausgabe=list=>list.filter(a=>a.betrag>0||a.text).map(a=>(a.text||'ohne Bezeichnung')+' '+geld(a.betrag)).join('; ');
  vergleich('Ausgaben aus der Kasse',ausgabe(alt.ausgaben),ausgabe(neu.ausgaben));
  vergleich('Quittungen bestätigt',alt.quittungen?'ja':'nein',neu.quittungen?'ja':'nein');
  vergleich('Art der Kassenzählung',alt.kasse?.modus,neu.kasse?.modus);
  vergleich('Bestand nach Kassenzählung',alt.kasse?.bestand===undefined?'':geld(alt.kasse.bestand),neu.kasse?.bestand===undefined?'':geld(neu.kasse.bestand));
  if(neu.kasse?.modus==='stueckelung'||alt.kasse?.modus==='stueckelung')vergleich('Scheine und Münzen',(alt.kasse?.stueckelung||[]).join(','),(neu.kasse?.stueckelung||[]).join(','));
  vergleich('Bemerkungen',alt.bemerkung,neu.bemerkung);
  return liste;
}
