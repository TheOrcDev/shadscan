import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";

const NOTES = [
  { id: "1", title: "Groceries" },
  { id: "2", title: "Release checklist" },
];

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="text-2xl font-semibold">Notes</h1>
      <ul className="mt-4 space-y-2">
        {NOTES.map((note) => (
          <li className="flex items-center justify-between" key={note.id}>
            <span>{note.title}</span>
            <Button size="icon" type="button" variant="ghost">
              <Trash2 data-icon="inline-start" />
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
}
