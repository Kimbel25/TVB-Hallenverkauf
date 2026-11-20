// Lesbare Datei- und Ordnernamen. Ordner = Datum_Hallenverkauf_Mannschaft; Dateien erhalten
// bei kompletten Abrechnungen „_komplett“ und bei Korrekturen (ab 6.4) zusätzlich „_<Stand>“.
const NEU=['6.0','6.1','6.4'];
function basisname(data){
  const team=data.mannschaft.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g,'_').replace(/[. ]+$/g,'').slice(0,100)||'Mannschaft';
  let name=data.datum+'_Hallenverkauf_'+team;
  if(['5.0',...NEU].includes(data.version)){while(new TextEncoder().encode(name).length>230)name=[...name].slice(0,-1).join('');name=name.replace(/[. ]+$/g,'');}
  return name;
}
export function dateiname(data) {
  return basisname(data)+(NEU.includes(data.version)&&data.abschlussstatus==='komplett'?'_komplett':'');
}
export function ordnername(data){return basisname(data);}
