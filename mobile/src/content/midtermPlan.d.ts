export type PlanTask={id:string;subject:string;text:string;minutes:number};
export type PlanDay={date:string;label:string;weekend?:boolean;tasks:PlanTask[]};
export type PlanPhase={tag:string;name:string;range:string;note:string;days:PlanDay[]};
export const planData:{deckKey:string;kind:string;subject:string;title:string;app:string;units:[];total:number;phases:PlanPhase[];summary:string;goals:string[][];allocation:string[][];rules:string[];examRules:string[];foot:string};
