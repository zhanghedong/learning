import { planData } from './midtermPlan.js';
import grade3b from './grade3b.json';
import grade4a from './grade4a.json';
import grade7b from './grade7b.json';
import grade8s from './grade8s.json';
import characters from './characters.json';
import other from './other.json';
import type { Deck } from '../domain/flashcards';
import { RECITATION_KEY, recitationModel } from '../domain/recitations';
export const firstDeck: Deck = grade3b;
export const flashcardDecks: Deck[] = [grade3b,grade4a,grade7b,grade8s,characters,other];
export const recitationDeck: Deck = {deckKey:RECITATION_KEY,kind:'recitations',subject:'chinese',title:'八上语文必背古诗文',app:'pep-chinese-grade8a-recitations',total:recitationModel.itemMap.size,units:[]};
export const planDeck: Deck = planData;
export const manifest: Deck[] = [...flashcardDecks,recitationDeck,planDeck];
export function findDeck(key?: string) { return manifest.find(d=>d.deckKey===key)??firstDeck; }
