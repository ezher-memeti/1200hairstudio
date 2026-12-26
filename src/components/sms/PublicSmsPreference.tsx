"use client";
import { useEffect, useState } from "react";
import SmsPreferenceControl from "./SmsPreferenceControl";

export default function PublicSmsPreference() {
  const [link,setLink] = useState("");
  useEffect(() => {
    const read = () => setLink(window.location.hash.slice(1));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return link ? <SmsPreferenceControl key={link} link={link}/> : null;
}
