import "server-only";
import { customerCalendarOwner } from "./auth";
import { customerIntegration } from "./store";
import { customerJson,customerError } from "./http";
import { parsePage,pageRange } from "@/lib/pagination/index";
import { readPage } from "@/lib/pagination/query";

export async function customerCalendarHistory(request:Request) {
  try {
    const {user,customer,db,config}=await customerCalendarOwner();
    const params=new URL(request.url).searchParams,status=params.get("status")??"all";
    if([...params.keys()].some(key=>!["page","pageSize","status"].includes(key))||!["all","pending","processing","completed","failed","superseded"].includes(status))throw new Error("invalid_request");
    const pageRequest=parsePage(Object.fromEntries(params));
    const integration=await customerIntegration(db,customer.id,user.id,config.environment);
    if(!integration)return customerJson({success:true,...pageRequest,page:1,total:0,items:[]});
    const result=await readPage<{id:string;operation:string;status:string;updated_at:string}>(pageRequest,page=>{
      let query=db.from("customer_calendar_sync_jobs").select("id,operation,status,updated_at",{count:"exact"}).eq("integration_id",integration.id);
      if(status!=="all")query=query.eq("status",status);
      return query.order("updated_at",{ascending:false}).order("id",{ascending:false}).range(...pageRange({...pageRequest,page}));
    });
    return customerJson({success:true,...result});
  }catch(error){return customerError(error);}
}
