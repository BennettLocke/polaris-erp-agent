import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { FileImage, FolderOpen, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import "./gift-import.css";

export type LocalFile = { file: File; path: string };

async function walk(entry:FileSystemEntry):Promise<LocalFile[]> {
  if(entry.isFile){
    const file=await new Promise<File>((resolve,reject)=>(entry as FileSystemFileEntry).file(resolve,reject));
    return [{file,path:entry.fullPath.slice(1)}];
  }
  const reader=(entry as FileSystemDirectoryEntry).createReader();
  const result:LocalFile[]=[];
  for(;;){
    const entries=await new Promise<FileSystemEntry[]>((resolve,reject)=>reader.readEntries(resolve,reject));
    if(!entries.length)return result;
    for(const e of entries)result.push(...await walk(e));
  }
}

function fromFiles(files: FileList) {
  return Array.from(files, file => ({ file, path: file.webkitRelativePath || file.name }));
}

type Props = {
  accept: string;
  heading: string;
  description: string;
  disabled: boolean;
  onFiles: (files: LocalFile[]) => void;
  onReadStart: () => void;
  onReadError: (reason: string) => void;
  children?: ReactNode;
};

export function ListingFileDrop({ accept, heading, description, disabled, onFiles, onReadStart, onReadError, children }: Props) {
  const [reading, setReading] = useState(false);
  const token = useRef(0);
  const images = useRef<HTMLInputElement>(null);
  const directory = useRef<HTMLInputElement>(null);
  useEffect(() => () => { token.current++; }, []);
  const locked = disabled || reading;

  async function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (locked) return;
    const entries = Array.from(event.dataTransfer.items, item => item.webkitGetAsEntry?.())
      .filter((entry): entry is FileSystemEntry => !!entry);
    if (!entries.length) return onFiles(fromFiles(event.dataTransfer.files));
    const current = ++token.current;
    onReadStart();
    setReading(true);
    try {
      const groups = await Promise.all(entries.map(walk));
      if (current === token.current) onFiles(groups.flat());
    } catch {
      if (current === token.current) onReadError("无法读取文件夹，请重新选择");
    } finally {
      if (current === token.current) setReading(false);
    }
  }

  return <div className="gi-drop" onDragOver={e => e.preventDefault()} onDrop={drop}>
    <Upload size={25}/>
    <strong role="status">{reading ? "正在读取文件…" : heading}</strong>
    <span>{description}</span>
    <div className="gi-tools">
      {[images, directory].map((ref, index) => <input key={index} ref={ref} hidden disabled={locked} type="file" multiple
        {...(index ? { webkitdirectory: "" } : { accept })}
        onChange={e => {
          if (e.currentTarget.files?.length) onFiles(fromFiles(e.currentTarget.files));
          e.currentTarget.value = "";
        }}/>)}
      <Button variant="outline" disabled={locked} onClick={() => images.current?.click()}><FileImage/>选择图片 / ZIP</Button>
      <Button variant="outline" disabled={locked} onClick={() => directory.current?.click()}><FolderOpen/>选择文件夹</Button>
    </div>
    {children}
  </div>;
}
