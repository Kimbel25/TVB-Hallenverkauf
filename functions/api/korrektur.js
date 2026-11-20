import {kassiererEndpoint} from './submit.js';
// Lädt eine komplette, signierte JSON zur Korrektur (Kassierer-Passwort erforderlich).
export const onRequestPost=context=>kassiererEndpoint(context,true,true);
