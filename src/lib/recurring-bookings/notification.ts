import { compactSms } from "@/lib/sms/core";
export type SeriesSummary = {
  action: "created" | "paused" | "resumed" | "cancelled" | "rescheduled";
  frequency: "weekly" | "biweekly"; weekday: number; time: string;
  first: string; last: string; count: number; name?: string;
};

export function seriesMessage(series: SeriesSummary, locale: string) {
  const de = locale === "de";
  const language = de ? "de-CH" : "en-GB";
  const date = (key: string) => new Intl.DateTimeFormat(language, {dateStyle:"short", timeZone:"UTC"}).format(new Date(key + "T12:00:00Z"));
  const weekday = new Intl.DateTimeFormat(language, {weekday:"long",timeZone:"UTC"}).format(new Date(Date.UTC(2024,0,series.weekday || 7)));
  const actions = de
    ? {created:"Terminserie bestätigt",paused:"Terminserie pausiert",resumed:"Terminserie fortgesetzt",cancelled:"Terminserie storniert",rescheduled:"Terminserie verschoben"}
    : {created:"Series confirmed",paused:"Series paused",resumed:"Series resumed",cancelled:"Series cancelled",rescheduled:"Series rescheduled"};
  const frequency = series.frequency === "weekly" ? (de ? "Wöchentlich" : "Weekly") : (de ? "Alle zwei Wochen" : "Every two weeks");
  return { title: actions[series.action], body: [series.name, frequency + " · " + weekday + " " + series.time, date(series.first) + " – " + date(series.last), series.count + (de ? " Termine" : " appointments")].filter(Boolean).join(" · ") };
}

export function compactSeriesSms(series: SeriesSummary, locale: string, url: string) {
  const de=locale==="de";
  const action=de ? {created:"Serie bestaetigt",paused:"Serie pausiert",resumed:"Serie fortgesetzt",cancelled:"Serie storniert",rescheduled:"Serie verschoben"} : {created:"Series confirmed",paused:"Series paused",resumed:"Series resumed",cancelled:"Series cancelled",rescheduled:"Series rescheduled"};
  const interval=series.frequency==="weekly"?"1":"2";
  const date=(value:string)=>value.slice(8,10)+"."+value.slice(5,7)+"."+value.slice(2,4);
  const text=action[series.action]+" "+series.count+"x, "+interval+(de?"-woechentlich ":"-weekly ")+series.time+"\n"+date(series.first)+"-"+date(series.last)+"\n"+(de?"Termine/SMS: ":"Bookings/SMS: ")+url;
  return compactSms(text,action[series.action]+" "+series.count+"x "+date(series.first)+"-"+date(series.last)+"\n"+(de?"Termine/SMS: ":"Bookings/SMS: ")+url);
}
