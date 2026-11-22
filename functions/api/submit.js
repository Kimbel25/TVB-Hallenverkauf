import {offeneBasis,signatur,signaturGueltig,kanonisch} from '../../lib/belegschutz.js';
import {validieren, PublicError, NEUE_FORMATE, aenderungen} from '../../lib/abrechnung.js';
import {Dropbox} from '../../lib/dropbox.js';
import {dateiname,ordnername} from '../../lib/dateiname.js';
import {createPdf} from '../../lib/pdf.js';
const headers = {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
const reply = (data, status=200) => new Response(JSON.stringify(data), {status,headers});
export async function readInput(request) {
  // Tatsächliche Bytes begrenzen, unabhängig vom Content-Length-Header.
  const reader = request.body?.getReader();
  if (!reader) throw new PublicError('Leere Abrechnung.');
  let size=0; const chunks=[];
  try {
    for (;;) {
      const {value, done} = await reader.read(); if(done) break;
      size += value.length;
      if(size > 50000) { await reader.cancel(); throw new PublicError('Abrechnung zu groß.',413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset=0;
  for(const chunk of chunks) {bytes.set(chunk,offset); offset += chunk.length;}
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new PublicError('Ungültiges JSON.');}
}
export async function sameSecret(actual, expected) {
  if(typeof actual !== 'string') return false;
  const encode = value => new TextEncoder().encode(value);
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256',encode(actual)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256',encode(expected)));
  let diff=0; for(let i=0; i<a.length; i++) diff |= a[i]^b[i];
  return diff === 0;
}
export async function handle({request,env},preview=false) {
  try {
    if(request.headers.get('Origin') !== new URL(request.url).origin) throw new PublicError('Zugriff verweigert.',403);
    if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new PublicError('JSON erforderlich.',415);
    if(!env.ASSETS || (!preview && (!env.TVB_VEREINSCODE || !env.DROPBOX_APP_KEY || !env.DROPBOX_APP_SECRET || !env.DROPBOX_REFRESH_TOKEN))) {
      throw new PublicError('Serverkonfiguration muss vom Kassenwart geprüft werden.',503);
    }
    const input = await readInput(request);
    const data = validieren(input);
    const neuesFormat=NEUE_FORMATE.includes(data.version);
    const kassiererAbschluss=neuesFormat&&data.kassenVerantwortung==='kassierer'&&data.abschlussstatus==='komplett'&&!input.korrektur;
    if(!preview&&input.korrektur)return await korrekturSpeichern(input,data,request,env);
    if(kassiererAbschluss || (preview&&neuesFormat&&data.abschlussstatus==='komplett'))await kassiererPruefen(input.kassiererPasswort,env);
    if(kassiererAbschluss && !await signaturGueltig(offeneBasis(data),input.nachweisOffen,env))throw new PublicError('Die geladene Vorlage ist verändert oder nicht gültig. Bitte die originale offene JSON laden.',400);
    if(!preview && !kassiererAbschluss && !await sameSecret(input?.vereinscode,env.TVB_VEREINSCODE)) throw new PublicError('Der Vereinscode ist falsch.',403,'vereinscode');
    let dropbox;
    if(data.version==='6.4'&&!preview){
      // Belegnummer vor PDF und Signatur festlegen. Beim Kassierer-Abschluss stammt sie aus der signierten
      // offenen Vorlage; sonst vergibt der Server sie (vom Browser gesendete Nummern zählen nicht).
      if(!kassiererAbschluss){delete data.belegnummer;delete data.korrekturen;}
      else if(!data.belegnummer)throw new PublicError('Die geladene Vorlage hat keine Belegnummer.',400);
      dropbox=new Dropbox(env);await dropbox.connect();
      if(!data.belegnummer)data.belegnummer=await belegnummerReservieren(dropbox,data);
    }
    if(neuesFormat) data.pruefung={verfahren:'HMAC-SHA256',signatur:await signatur(data,env)};
    const fontResponse = await env.ASSETS.fetch(new URL('/assets/fonts/NotoSans.deflate',request.url));
    if(!fontResponse.ok) throw new Error('font');
    // Vor dem ersten Dropbox-Schreibvorgang auf vollständig erzeugbares PDF prüfen.
    const pdf = await createPdf(data,await fontResponse.arrayBuffer());
    if(preview) return new Response(pdf,{headers:{'Content-Type':'application/pdf','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Disposition':"inline; filename=\"Hallenverkauf.pdf\"; filename*=UTF-8''"+encodeURIComponent(dateiname(data)+'.pdf')}});
    const json = new TextEncoder().encode(JSON.stringify(data,null,2));
    if(!dropbox){dropbox = new Dropbox(env);await dropbox.connect();}
    await dropbox.folder('/Abrechnungen');
    await dropbox.folder('/Abrechnungen/V4_1');
    // Globale ID statt Datum/Mannschaft im Pfad: geänderte Daten unter gleicher ID kollidieren.
    let path = '/Abrechnungen/V4_1/' + data.id;
    if(['5.0',...NEUE_FORMATE].includes(data.version)) {
      const base='/Abrechnungen/V'+data.version.replace('.','_');
      await dropbox.folder(base);await dropbox.folder(base+'/_Vorgaenge');
      if(neuesFormat){
        await dropbox.file(base+'/_Vorgaenge/'+data.id+'.basis.lock',new TextEncoder().encode(kanonisch(offeneBasis(data))));
        await dropbox.file(base+'/_Vorgaenge/'+data.id+'.'+data.abschlussstatus+'.lock',json);
      }else await dropbox.file(base+'/_Vorgaenge/'+data.id+'.lock',json);
      const ordner=await ordnerReservieren(dropbox,base,ordnername(data),data.id);
      await dropbox.folder(base+'/'+ordner);
      path=base+'/'+ordner+'/'+ordner+(neuesFormat&&data.abschlussstatus==='komplett'?'_komplett':'');
    } else if(['4.2','4.3','4.4','4.5'].includes(data.version)) {
      const base='/Abrechnungen/V'+data.version.replace('.','_');
      await dropbox.folder(base);
      await dropbox.folder(base+'/_Vorgaenge');
      await dropbox.file(base+'/_Vorgaenge/'+data.id+'.lock',json);
      const dir=base+'/'+data.id;
      await dropbox.folder(dir);
      path=dir+'/'+dateiname(data);
    }
    const jsonFile = await dropbox.file(path + '.json',json);
    const pdfFile = await dropbox.file(path + '.pdf',pdf,{notify:true});
    return reply({ok:true, version:data.version, id:data.id, status:'vollständig', ...(neuesFormat?{abrechnungsstatus:data.abschlussstatus}:{}), ...(data.belegnummer?{belegnummer:data.belegnummer}:{}), dateien:{json:jsonFile,pdf:pdfFile}});
  } catch(error) {
    // Keine Zugangsdaten, Nutzdaten oder Dropbox-Antworten in Logs/Fehlermeldungen.
    if(error instanceof PublicError) return reply({ok:false,error:error.message,...(error.code?{code:error.code}:{})},error.status);
    return reply({ok:false,error:'Übermittlung nicht bestätigt. Bitte dieselbe Abrechnung erneut übermitteln.'},503);
  }
}

export const onRequestPost = context => handle(context);

export async function kassiererPruefen(passwort,env){
 if(!env.TVB_KASSIERER_PASSWORT)throw new PublicError('Das Kassierer-Passwort ist am Server noch nicht eingerichtet.',503);
 if(!await sameSecret(passwort,env.TVB_KASSIERER_PASSWORT))throw new PublicError('Das Kassierer-Passwort ist falsch.',403,'passwort');
}
export async function kassiererEndpoint(context,importieren=false,korrektur=false){
 try{
  const {request,env}=context;
  if(request.headers.get('Origin')!==new URL(request.url).origin)throw new PublicError('Zugriff verweigert.',403);
  if(request.headers.get('Content-Type')?.split(';')[0]!=='application/json')throw new PublicError('JSON erforderlich.',415);
  const input=await readInput(request);await kassiererPruefen(input.kassiererPasswort,env);
  if(!importieren)return reply({ok:true});
  const raw=input.beleg;
  if(korrektur){
    if(!NEUE_FORMATE.includes(raw?.version))throw new PublicError('Korrigiert werden komplette JSON-Abrechnungen ab Version 6.0.');
    const data=validieren({id:raw.id,abrechnung:raw});
    if(data.abschlussstatus!=='komplett')throw new PublicError('Diese Abrechnung ist noch offen. Bitte zuerst die Kassenzählung normal ergänzen; korrigiert werden nur komplette Abrechnungen.');
    if(!await signaturGueltig(data,raw.pruefung?.signatur,env))throw new PublicError('Die Datei ist verändert oder ihre Echtheit konnte nicht bestätigt werden. Bitte die Dropbox-JSON unverändert laden.');
    if(data.version==='6.0'&&(data.kasse.sonstigeEinnahmen>0))throw new PublicError('Abrechnungen mit sonstigen Bareinnahmen (Version 6.0) können nicht korrigiert werden.');
    const stand=(data.korrekturen?.length?data.korrekturen[data.korrekturen.length-1].stand:1);
    return reply({ok:true,abrechnung:data,stand});
  }
  if(!NEUE_FORMATE.includes(raw?.version))throw new PublicError('Bitte eine offene JSON-Abrechnung aus Version 6.0 oder neuer laden. Alte fertige Abrechnungen werden nicht verändert.');
  const data=validieren({id:raw.id,abrechnung:raw});
  if(data.abschlussstatus!=='offen')throw new PublicError('Diese Abrechnung ist bereits komplett. Bitte die offene Ausgangsdatei laden.');
  if(!await signaturGueltig(data,raw.pruefung?.signatur,env))throw new PublicError('Die Datei ist verändert oder ihre Echtheit konnte nicht bestätigt werden. Bitte die originale Dropbox-JSON laden.');
  return reply({ok:true,abrechnung:data,nachweisOffen:raw.pruefung.signatur});
 }catch(error){return reply({ok:false,error:error instanceof PublicError?error.message:'Import konnte nicht geprüft werden.'},error instanceof PublicError?error.status:503);}
}

// Lesbaren Ordner reservieren; dieselbe Vorgangs-ID erhält bei Wiederholung denselben Ordner.
async function ordnerReservieren(dropbox,base,basis,id){
  for(let i=1;i<=30;i++){
    const kandidat=basis+(i===1?'':' ('+i+')');
    try{
      await dropbox.file(base+'/_Vorgaenge/Ordner_'+kandidat+'.lock',new TextEncoder().encode(JSON.stringify({id})));
      return kandidat;
    }catch(error){if(!(error instanceof PublicError)||error.status!==409)throw error;}
  }
  throw new PublicError('Zu viele gleichnamige Abrechnungen. Bitte den Kassenwart kontaktieren.',409);
}
// Belegnummer V + JJMMTT + laufende Nummer des Tages. Jede Nummer wird über eine Sperrdatei mit der
// Vorgangs-ID reserviert (mode add): parallel nie doppelt, bei Wiederholung dieselbe Nummer.
export async function belegnummerReservieren(dropbox,data){
  const prefix='V'+data.datum.slice(2).replaceAll('-','');
  await dropbox.folder('/Abrechnungen');await dropbox.folder('/Abrechnungen/_Belegnummern');
  for(let n=1;n<=999;n++){
    try{
      await dropbox.file('/Abrechnungen/_Belegnummern/'+prefix+'-'+n+'.lock',new TextEncoder().encode(JSON.stringify({id:data.id})));
      return prefix+'-'+n;
    }catch(error){if(!(error instanceof PublicError)||error.status!==409)throw error;}
  }
  throw new PublicError('Für dieses Datum sind keine Belegnummern mehr frei.',409);
}
// Korrektur einer kompletten Abrechnung (Kassierer-Passwort). Das Original bleibt unverändert;
// die korrigierte Fassung liegt im selben Ordner als „…_komplett_<Stand>“ mit Protokoll im JSON.
async function korrekturSpeichern(input,data,request,env){
  await kassiererPruefen(input.kassiererPasswort,env);
  const k=input.korrektur,raw=k?.original;
  if(!raw||typeof raw!=='object'||!NEUE_FORMATE.includes(raw.version))throw new PublicError('Bitte die komplette JSON-Abrechnung (ab Version 6.0) laden.');
  const original=validieren({id:raw.id,abrechnung:raw});
  if(original.abschlussstatus!=='komplett')throw new PublicError('Korrigiert werden nur komplette Abrechnungen. Offene Abrechnungen bitte zuerst normal abschließen.');
  if(!await signaturGueltig(original,raw.pruefung?.signatur,env))throw new PublicError('Die geladene JSON ist verändert oder ihre Echtheit konnte nicht bestätigt werden. Bitte die Datei aus Dropbox unverändert laden.');
  if(data.version!=='6.4'||data.id!==original.id)throw new PublicError('Die Korrektur passt nicht zur geladenen Abrechnung.');
  if(data.abschlussstatus!=='komplett')throw new PublicError('Für die Korrektur bitte die Kassenzählung eintragen.');
  if(typeof k.grund!=='string'||!k.grund.trim())throw new PublicError('Bitte einen Korrekturgrund angeben.');
  if(typeof k.datum!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(k.datum)||Math.abs(Date.parse(k.datum)-Date.now())>3*86400000)throw new PublicError('Ungültiges Korrekturdatum.');
  const liste=aenderungen(original,data);
  if(!liste.length)throw new PublicError('Es wurde nichts geändert.');
  const bisher=original.korrekturen||[];
  const stand=(bisher.length?bisher[bisher.length-1].stand:1)+1;
  const dropbox=new Dropbox(env);await dropbox.connect();
  delete data.ersetzt;if(original.ersetzt)data.ersetzt=original.ersetzt;
  data.belegnummer=original.belegnummer||await belegnummerReservieren(dropbox,original);
  data.korrekturen=[...bisher,{stand,datum:k.datum,grund:k.grund.normalize('NFC').trim().slice(0,500),aenderungen:liste,vorherSignatur:raw.pruefung.signatur}];
  // Erneut durch die Prüfung schicken, damit das gespeicherte JSON exakt dem späteren Ladeergebnis entspricht.
  const geprueft=validieren({id:data.id,abrechnung:data});
  geprueft.pruefung={verfahren:'HMAC-SHA256',signatur:await signatur(geprueft,env)};
  const fontResponse=await env.ASSETS.fetch(new URL('/assets/fonts/NotoSans.deflate',request.url));
  if(!fontResponse.ok)throw new Error('font');
  const pdf=await createPdf(geprueft,await fontResponse.arrayBuffer());
  const json=new TextEncoder().encode(JSON.stringify(geprueft,null,2));
  const base='/Abrechnungen/V'+original.version.replace('.','_');
  await dropbox.folder(base);await dropbox.folder(base+'/_Vorgaenge');
  // Ein Korrekturstand ist unveränderlich; abweichender Inhalt unter gleichem Stand wird abgelehnt.
  try{await dropbox.file(base+'/_Vorgaenge/'+data.id+'.korrektur'+stand+'.lock',json);}
  catch(error){
    if(error instanceof PublicError&&error.status===409)throw new PublicError('Für diese Abrechnung gibt es bereits Korrekturstand '+stand+'. Bitte die neueste JSON (…_'+stand+'.json) laden und von dort aus weiter korrigieren.',409);
    throw error;
  }
  const ordner=await ordnerReservieren(dropbox,base,ordnername(original),data.id);
  await dropbox.folder(base+'/'+ordner);
  const path=base+'/'+ordner+'/'+ordner+'_komplett_'+stand;
  const jsonFile=await dropbox.file(path+'.json',json);
  const pdfFile=await dropbox.file(path+'.pdf',pdf,{notify:true});
  return reply({ok:true,version:geprueft.version,id:geprueft.id,status:'vollständig',abrechnungsstatus:'komplett',belegnummer:geprueft.belegnummer,korrekturStand:stand,dateien:{json:jsonFile,pdf:pdfFile}});
}
