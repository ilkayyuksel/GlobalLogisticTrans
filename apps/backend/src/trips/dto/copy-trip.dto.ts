import { ApiProperty } from "@nestjs/swagger";

import { IsCalendarDateString } from "../../common/validators/is-calendar-date-string.validator";

/**
 * The day a Trip is copied to, and nothing else.
 *
 * What is copied is the backend's decision (`toCopiedTripData`), so a caller
 * cannot smuggle a status, a driver or a price into the new Trip.
 */
export class CopyTripDto {
  @ApiProperty({
    description:
      "The day the copy is planned on. Must differ from the day the source Trip is planned on.",
    format: "date",
    example: "2026-12-29",
  })
  @IsCalendarDateString()
  planningDate!: string;
}
