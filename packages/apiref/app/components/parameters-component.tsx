import { Separator } from '@zukhruf/shadcn';
import type { ParameterObject } from 'openapi3-ts/oas31';
import React from 'react';

import { isBlank } from '@sdk-it/spec/json.js';

import { Description } from './description.tsx';
import { SchemaComponent } from './schema-component.tsx';

interface ParametersComponentProps {
  parameters: ParameterObject[];
  type: 'path' | 'query' | 'header';
}

export const ParametersComponent: React.FC<ParametersComponentProps> = ({
  parameters,
  type,
}) => {
  const filteredParams = parameters.filter((it) => it.in === type);

  if (filteredParams.length === 0) {
    return null;
  }

  return (
    <div>
      <h4 className="text-lg font-semibold">
        {`${type.charAt(0).toUpperCase() + type.slice(1)} Parameters`}
      </h4>
      <div className="space-y-2">
        {filteredParams.map((parameter) => {
          const example: unknown = parameter.example;
          return (
            <div key={parameter.name}>
              <Separator className="my-4" />
              <div className="mb-0.5 flex flex-wrap items-center gap-x-1">
                <code className="text-sm">{parameter.name}</code>
                {parameter.schema && (
                  <SchemaComponent
                    schema={parameter.schema}
                    {...(parameter.required === undefined
                      ? {}
                      : { required: parameter.required })}
                  />
                )}
              </div>

              <Description description={parameter.description} />

              {isBlank(example) ? (
                example
              ) : (
                <div>
                  <strong>Example:</strong> {JSON.stringify(example)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
