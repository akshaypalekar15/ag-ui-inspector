import { stringify } from "../format";

export default function JsonBlock({ value }: { value: unknown }) {
  return <pre className="json-block">{stringify(value)}</pre>;
}
