import RegisterManager from "@/components/admin/finance/RegisterManager";
import { getRegisterPagedData } from "@/lib/register/pagination";
import type { PageSearchParams } from "@/lib/pagination";
export default async function FinanceRegisterPage({searchParams}:{searchParams:Promise<PageSearchParams>}) {
  return <RegisterManager data={await getRegisterPagedData(await searchParams)}/>;
}
