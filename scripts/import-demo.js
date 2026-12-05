// One-time loader for the hosted demo database. Runs only when the DB has no venues.
const fs=require("fs"),path=require("path");const {PrismaClient}=require("@prisma/client");
(async()=>{const p=new PrismaClient();try{
 const file=path.join(__dirname,"..","prisma","demo-data.json");if(!fs.existsSync(file))return;
 const n=await p.venue.count();if(n>0){console.log("demo import: skipped");return;}
 const data=JSON.parse(fs.readFileSync(file,"utf8"));
 await p.$transaction(async tx=>{await tx.$executeRawUnsafe("SET session_replication_role = replica");
  for(const [t,rows] of Object.entries(data)){if(!rows.length)continue;
   await tx.$executeRawUnsafe(`INSERT INTO "${t}" SELECT * FROM json_populate_recordset(null::"${t}", $1::json)`,JSON.stringify(rows));}
  await tx.$executeRawUnsafe("SET session_replication_role = DEFAULT");},{timeout:120000});
 console.log("demo import: done");}catch(e){console.error("demo import failed",e);}finally{await p.$disconnect();}})();
