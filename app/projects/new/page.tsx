"use client";

import { useEffect, useState } from "react";
import { auth } from "@/lib/firebase";
import type { CreatableOrganization } from "@/lib/organizations";
import { useRouter } from "next/navigation";
import { useAuth } from "@/app/AuthProvider";

export default function NewProjectPage() {
  const router = useRouter();
  const { profile } = useAuth();
  const uid = profile?.uid;

  const [title, setTitle] = useState("");
  const [organizationResult, setOrganizationResult] = useState<{ uid: string; items: CreatableOrganization[] } | null>(null);
  const [organizationId, setOrganizationId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const organizations = organizationResult && organizationResult.uid === uid ? organizationResult.items : null;
  const selectedOrganizationId = organizations?.some(({ id }) => id === organizationId) ? organizationId : "";

  useEffect(() => {
    const user = auth.currentUser;
    if (!uid || user?.uid !== uid) return;
    const controller = new AbortController();
    void (async () => {
      const response = await fetch("/api/projects", {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("公演を作成できる団体を確認できませんでした");
      const { organizations: items } = await response.json() as { organizations: CreatableOrganization[] };
      if (controller.signal.aborted) return;
      setOrganizationResult({ uid, items });
      setOrganizationId(items.length === 1 ? items[0].id : "");
    })().catch(() => {
      if (!controller.signal.aborted) setError("公演を作成できる団体を確認できませんでした");
    });
    return () => controller.abort();
  }, [uid]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    const user = auth.currentUser;
    if (!uid || user?.uid !== uid || !selectedOrganizationId || saving) return;
    setError("");
    setSaving(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title, organizationId: selectedOrganizationId }),
      });
      const result = await response.json() as { projectId?: string; error?: string };
      if (!response.ok || !result.projectId) throw new Error(result.error || "公演を作成できませんでした");
      router.push(`/projects/${result.projectId}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "公演を作成できませんでした");
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen p-6">
      <h1 className="text-2xl font-bold mb-4">公演作成</h1>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4 max-w-md">
        {error && <p role="alert">{error}</p>}
        {organizations === null && !error && <p>団体を確認しています…</p>}
        {organizations?.length === 0 && <p>公演を作成できる団体がありません。</p>}
        {!!organizations?.length && <label className="flex flex-col gap-1">
          <span>団体</span>
          <select className="border p-2 rounded" value={selectedOrganizationId}
            onChange={(e) => setOrganizationId(e.target.value)} required disabled={saving}>
            <option value="">団体を選択してください</option>
            {organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
          </select>
        </label>}
        <input
          type="text"
          className="border p-2 rounded"
          placeholder="公演タイトルを入力"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          required
        />

        <button
          type="submit"
          disabled={!selectedOrganizationId || saving}
          className="bg-blue-600 text-white px-4 py-2 rounded"
        >
          {saving ? "作成中…" : "作成する"}
        </button>
      </form>
    </div>
  );
}
