BEGIN;

-- Store UTC like createdAt. The Prisma adapter binds UTC timestamps without an offset.
ALTER TABLE "B2bLead"
  ADD COLUMN "consentAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "consentVersion" TEXT,
  ADD CONSTRAINT "B2bLead_consent_pair" CHECK (("consentAcceptedAt" IS NULL) = ("consentVersion" IS NULL));

-- The published policy is an editable TipTap document. Preserve the other blocks and inline marks.
DO $$
DECLARE
  doc jsonb;
  blocks jsonb := '[]';
  block jsonb;
  fields text[] := ARRAY['Фамилия, имя, отчество.', 'Электронный адрес.', 'Номера телефонов.',
                         'Город.', 'Формат сотрудничества.', 'Сведения о составе и содержании заявки.'];
  purpose text := 'приём и обработка заявок на оптовое сотрудничество, обратная связь с потенциальными партнёрами, согласование условий сотрудничества, подготовка коммерческих предложений и выставление счетов.';
  numbering text[] := ARRAY['5.4.', '5.5.', '5.6.', '5.7.', '5.8.', '5.8.1', '5.8.2', '5.8.3', '5.8.4'];
  next_number int := 1;
  in_section_five boolean := false;
  in_purposes boolean := false;
  added_purpose boolean := false;
  last_goal text;
BEGIN
  SELECT "richJson" INTO doc FROM "ContentBlock"
  WHERE brand = 'inner' AND page = 'legal-privacy' AND key = 'legal-privacy.body' FOR UPDATE;

  -- Empty CMS documents use the code fallback.
  IF COALESCE(jsonb_array_length(doc->'content'), 0) <= 1 THEN RETURN; END IF;

  FOR block IN SELECT value FROM jsonb_array_elements(doc->'content') LOOP
    IF block->>'type' = 'orderedList' AND jsonb_array_length(block->'content') = 3
       AND block#>>'{content,0,content,0,content,0,text}' = fields[1]
       AND block#>>'{content,1,content,0,content,0,text}' = fields[2]
       AND block#>>'{content,2,content,0,content,0,text}' = fields[3] THEN
      in_section_five := true;
      FOR i IN 1..6 LOOP
        blocks := blocks || jsonb_build_object('type','paragraph','content',jsonb_build_array(
          jsonb_build_object('type','text','text',format('5.%s.', i),'marks','[{"type":"bold"}]'::jsonb),
          jsonb_build_object('type','text','text',' ' || fields[i])
        ));
      END LOOP;
      CONTINUE;
    END IF;

    IF in_section_five AND block->>'type' = 'paragraph' THEN
      -- Only replace the exact numbered text node, with its existing marks.
      IF block->'content' @> jsonb_build_array(jsonb_build_object('text',numbering[next_number])) THEN
        block := replace(block::text, to_jsonb(numbering[next_number])::text,
          to_jsonb(CASE WHEN next_number <= 5 THEN format('5.%s.', next_number + 6)
                        ELSE format('5.11.%s', next_number - 5) END)::text)::jsonb;
        IF next_number = 9 THEN
          block := replace(block::text, 'п. 5.8.3', 'п. 5.11.3')::jsonb;
          in_section_five := false;
        END IF;
        next_number := next_number + 1;
      END IF;
    END IF;

    IF block->>'type' = 'paragraph' AND block->'content' @> '[{"text":"7.1."}]' THEN
      in_purposes := true;
    ELSIF in_purposes AND block->>'type' = 'bulletList' THEN
      last_goal := block#>>'{content,-1,content,0,content,-1,text}';
      IF last_goal LIKE 'предоставление доступа Пользователю%.'
         AND position('заявок на оптовое сотрудничество' in block::text) = 0 THEN
        block := jsonb_set(block, '{content,-1,content,0,content,-1,text}', to_jsonb(left(last_goal,-1) || ';'));
        block := jsonb_insert(block, '{content,-1}', jsonb_build_object('type','listItem','content',
          jsonb_build_array(jsonb_build_object('type','paragraph','content',
            jsonb_build_array(jsonb_build_object('type','text','text',purpose))))), true);
        added_purpose := true;
      END IF;
      in_purposes := false;
    END IF;
    blocks := blocks || block;
  END LOOP;

  IF next_number <> 10 OR NOT added_purpose OR position('п. 5.11.3' in blocks::text) = 0 THEN
    RAISE EXCEPTION 'Inner Health privacy text has changed. Review sections 5 and 7.1 before migrating.';
  END IF;
  UPDATE "ContentBlock" SET "richJson" = jsonb_set(doc, '{content}', blocks), "updatedAt" = now()
  WHERE brand = 'inner' AND page = 'legal-privacy' AND key = 'legal-privacy.body';
END $$;

COMMIT;
